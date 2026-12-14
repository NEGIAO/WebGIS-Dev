/** A task-local rollback stack. Transfer and rollback are mutually exclusive and idempotent. */
export class ImportResourceScope {
    private entries: Array<{ active: boolean; cleanup: () => unknown | Promise<unknown> }> = [];
    private state: 'active' | 'disposed' | 'transferred' = 'active';
    private disposal: Promise<void> | undefined;
    constructor(private readonly onError: (error: unknown) => void = () => undefined) {}

    /** Register cleanup at allocation time; late allocations after cancellation are cleaned immediately. */
    defer(cleanup: () => unknown | Promise<unknown>): () => void {
        const entry = { active: true, cleanup };
        if (this.state === 'disposed' || this.state === 'transferred') void this.run(entry);
        else if (this.state === 'active') this.entries.push(entry);
        return () => { entry.active = false; };
    }

    /** Transfer currently tracked resources only. Allocating afterward is invalid and immediately cleaned. */
    transfer(): void { if (this.state === 'active') { this.state = 'transferred'; this.entries = []; } }

    /** Roll back in allocation-reverse order while retaining every cleanup failure for diagnosis. */
    dispose(): Promise<void> {
        if (this.disposal) return this.disposal;
        if (this.state !== 'active') return Promise.resolve();
        this.state = 'disposed';
        const entries = this.entries.splice(0).reverse();
        this.disposal = (async () => { for (const entry of entries) await this.run(entry); })();
        return this.disposal;
    }

    private async run(entry: { active: boolean; cleanup: () => unknown | Promise<unknown> }): Promise<void> {
        if (!entry.active) return; entry.active = false;
        try { await entry.cleanup(); } catch (error) { this.onError(error); }
    }
}
