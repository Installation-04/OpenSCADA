const dict = {
  en: {
    connecting: 'Connecting…',
    connected: 'Connected',
    disconnected: 'Disconnected — retrying',
    noScreens: 'This project has no screens.',
    loading: 'Loading…',
    theme: 'Theme',
    light: 'Light',
    dark: 'Dark',
    badValue: 'No valid data',
    stale: 'Stale',
    on: 'ON',
    off: 'OFF',
    screen: 'Screen',
    notFound: 'Screen not found',
  },
  fr: {
    connecting: 'Connexion…',
    connected: 'Connecté',
    disconnected: 'Déconnecté — nouvelle tentative',
    noScreens: "Ce projet n'a aucun écran.",
    loading: 'Chargement…',
    theme: 'Thème',
    light: 'Clair',
    dark: 'Sombre',
    badValue: 'Aucune donnée valide',
    stale: 'Périmé',
    on: 'MARCHE',
    off: 'ARRÊT',
    screen: 'Écran',
    notFound: 'Écran introuvable',
  },
} as const;

export type MessageKey = keyof (typeof dict)['en'];

export function pickLocale(lang: string | undefined): 'en' | 'fr' {
  return lang?.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export function t(key: MessageKey, lang?: string): string {
  const locale = pickLocale(lang ?? (typeof navigator !== 'undefined' ? navigator.language : 'en'));
  return dict[locale][key];
}
