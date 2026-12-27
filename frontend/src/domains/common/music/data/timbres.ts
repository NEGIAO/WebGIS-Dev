export type HeroTrackTimbre =
    | 'piano'
    | 'feltGrand'
    | 'modalPiano'
    | 'waveguidePiano'
    | 'sympatheticPiano'
    | 'crystalPiano'
    | 'balladPiano'
    | 'musicBox'
    | 'organ'
    | 'guitar'
    | 'marimba';

export type HeroTimbreMode = 'auto' | Exclude<HeroTrackTimbre, 'marimba'>;

export interface HeroTimbreOption {
    id: HeroTimbreMode;
    labelKey: string;
}

export const HERO_TIMBRE_OPTIONS: readonly HeroTimbreOption[] = Object.freeze([
    { id: 'auto', labelKey: 'landing.timbreAuto' },
    { id: 'piano', labelKey: 'landing.timbrePiano' },
    { id: 'feltGrand', labelKey: 'landing.timbreFeltGrand' },
    { id: 'modalPiano', labelKey: 'landing.timbreModalPiano' },
    { id: 'waveguidePiano', labelKey: 'landing.timbreWaveguidePiano' },
    { id: 'sympatheticPiano', labelKey: 'landing.timbreSympatheticPiano' },
    { id: 'crystalPiano', labelKey: 'landing.timbreCrystalPiano' },
    { id: 'balladPiano', labelKey: 'landing.timbreBalladPiano' },
    { id: 'musicBox', labelKey: 'landing.timbreMusicBox' },
    { id: 'organ', labelKey: 'landing.timbreOrgan' },
    { id: 'guitar', labelKey: 'landing.timbreGuitar' },
]);

export const getTimbreOptionLabelKey = (mode: HeroTimbreMode): string =>
    HERO_TIMBRE_OPTIONS.find((opt) => opt.id === mode)?.labelKey ?? 'landing.timbreAuto';
