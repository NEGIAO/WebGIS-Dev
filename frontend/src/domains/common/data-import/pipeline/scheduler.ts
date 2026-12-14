import { ImportPipelineError } from './errors';

export interface ImportSlot {
    release(): void;
    /** Keep scene ownership but give up the global heavy-work permit while a modal awaits input. */
    suspend(): void;
    resume(): Promise<void>;
}
type Reservation = ImportSlot & { state: 'active' | 'suspended' | 'queued' | 'released' };
type Waiter = { key: string; signal: AbortSignal; slot?: Reservation; resolve: (slot: ImportSlot) => void; reject: (reason: unknown) => void; abort: () => void };
const scenes = new Map<string, Reservation>();
const queue: Waiter[] = [];
const MAX_ACTIVE = 2;
const MAX_QUEUED = 32;
let active = 0;

/** Admit at most two preparations globally and one per scene, retaining slots for uninterruptible SDK work. */
export function acquireImportSlot(key: string, signal: AbortSignal): Promise<ImportSlot> {
    return enqueue(key, signal);
}

/** Queue initial work or the continuation of a scene that already owns its exclusive reservation. */
function enqueue(key: string, signal: AbortSignal, slot?: Reservation): Promise<ImportSlot> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (!slot && queue.length >= MAX_QUEUED) return Promise.reject(new ImportPipelineError('IMPORT_QUEUE_FULL', '等待导入的数据过多，请稍后重试'));
    return new Promise((resolve, reject) => {
        const waiter: Waiter = { key, signal, slot, resolve, reject, abort: () => {
            const index = queue.indexOf(waiter);
            if (index >= 0) queue.splice(index, 1);
            signal.removeEventListener('abort', waiter.abort);
            reject(signal.reason ?? new ImportPipelineError('CANCELLED', '导入已取消'));
            drain();
        } };
        signal.addEventListener('abort', waiter.abort, { once: true });
        queue.push(waiter); drain();
    });
}

/** Release a global permit independently of the exclusive scene lock. All operations are idempotent. */
function createReservation(key: string, signal: AbortSignal): Reservation {
    let resuming: Promise<void> | undefined;
    const slot: Reservation = {
        state: 'active',
        release() {
            if (slot.state === 'released') return;
            if (slot.state === 'active') active--;
            const pending = queue.find((entry) => entry.slot === slot);
            if (pending) { queue.splice(queue.indexOf(pending), 1); signal.removeEventListener('abort', pending.abort); pending.reject(signal.reason ?? new ImportPipelineError('CANCELLED', '导入已结束')); }
            slot.state = 'released'; if (scenes.get(key) === slot) scenes.delete(key); drain();
        },
        suspend() { if (slot.state === 'active') { slot.state = 'suspended'; active--; drain(); } },
        resume() {
            if (signal.aborted) return Promise.reject(signal.reason);
            if (slot.state === 'active') return Promise.resolve();
            if (slot.state === 'released') return Promise.reject(new ImportPipelineError('TARGET_STALE', '导入已结束'));
            if (resuming) return resuming;
            slot.state = 'queued';
            resuming = enqueue(key, signal, slot).then(() => undefined).finally(() => { resuming = undefined; });
            return resuming;
        },
    };
    return slot;
}

/** Skip busy scenes so one stalled SDK cannot block unrelated scenes. */
function drain(): void {
    while (active < MAX_ACTIVE) {
        const index = queue.findIndex((entry) => entry.slot ? scenes.get(entry.key) === entry.slot : !scenes.has(entry.key));
        if (index < 0) return;
        const waiter = queue.splice(index, 1)[0]!;
        waiter.signal.removeEventListener('abort', waiter.abort);
        if (waiter.signal.aborted) { waiter.reject(waiter.signal.reason); continue; }
        const slot = waiter.slot ?? createReservation(waiter.key, waiter.signal);
        slot.state = 'active'; scenes.set(waiter.key, slot); active++;
        waiter.resolve(slot);
    }
}
