/**
 * Slot / game URL analysis.
 *
 * A casino URL is not one thing. Three shapes matter, and each answers a
 * different question:
 *
 *  - `home`  — the operator's own domain. Verified by register + brand checks.
 *  - `slot`  — a game page on one host that legitimately serves games
 *              (`stake.com/casino/games/sweet-bonanza`). The game itself is a
 *              third-party product: the page may be genuine even when the
 *              provider named in the URL does not exist.
 *  - `fake`  — a game page that presents a licensed brand's games on a host
 *              that does not belong to that brand, or a game path that names a
 *              studio that publishes no such game. This is the classic
 *              "cheap clone with re-skinned slots" pattern: the domain is the
 *              operator's, the game is somebody else's, and no provider ever
 *              shipped it.
 *
 * The rules below are deliberately conservative: a "fake" shape is only ever
 * produced from concrete, checkable facts (host is not the brand, provider slug
 * is not a known studio, the page does not name a licence), never from taste.
 */

export type UrlRole = "home" | "slot" | "page";

export interface SlotHint {
  role: UrlRole;
  /** Path segments split and decoded, without slashes. */
  segments: string[];
  /** Studio slug parsed from the path, when the path names one. */
  provider?: string;
  /** Game slug parsed from the path, when the path names one. */
  game?: string;
  /** True when the path itself claims a game (not just any sub-page). */
  isGame: boolean;
}

const GAME_MARKERS = /^(?:slot|slots|game|games|play|spielen|igrat|igra|igry|spin|pokies|casino-games?)$/i;
const GAME_VERBS = /^(?:play|demo|free|fun|real|spielen|igrat|igra|spin)-/i;
const PROVIDER_MARKERS = /^(?:provider|providers|studio|studios|software|vendor|vendors|by)$/i;
const PROVIDER_SEGMENT = /^[a-z0-9]+(?:[-_][a-z0-9]+){0,2}$/i;
const NUMERIC = /^\d+$/;

/**
 * Splits a URL into the shape the report needs. Query strings and fragments are
 * ignored: `?game=sweet-bonanza` is only a hint, and a hint never outranks a path.
 */
export function parseSlotUrl(rawUrl: string): SlotHint {
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return { role: "home", segments: [], isGame: false };
  }
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try { return decodeURIComponent(segment).toLowerCase(); } catch { return segment.toLowerCase(); }
    })
    .filter((segment) => !/^(?:en|ru|de|es|fr|pt|it|pl|tr|uk|nl|sv|en-us|en-gb|ru-ru)$/.test(segment))
    .filter((segment) => segment.length <= 120);
  if (!segments.length) return { role: "home", segments, isGame: false };

  const markerIndex = segments.findIndex((segment) => GAME_MARKERS.test(segment) || GAME_VERBS.test(segment));
  const providerIndex = segments.findIndex((segment) => PROVIDER_MARKERS.test(segment));
  const looksLikeGame = markerIndex >= 0 || providerIndex >= 0;

  if (!looksLikeGame) return { role: "page", segments, isGame: false };

  // Provider slug: the segment right after a marker such as /provider/ or
  // /studios/, or the segment between the marker and the game slug
  // (/slots/netent/sweet-bonanza). Studio names are short and never numeric.
  let provider: string | undefined;
  let game: string | undefined;
  const anchor = providerIndex >= 0 ? providerIndex : markerIndex;
  for (let index = anchor + 1; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!PROVIDER_SEGMENT.test(segment) || NUMERIC.test(segment)) continue;
    if (!provider) { provider = segment; continue; }
    if (!game) { game = segment; break; }
  }
  // The last segment wins as the game title when a deeper route is present:
  // /casino/games/sweet-bonanza has no provider, /slots/netent/theme/123/sweet-bonanza does.
  const tail = [...segments].reverse().find((segment) => /^[a-z0-9][a-z0-9-_]{2,}$/i.test(segment) && !NUMERIC.test(segment) && !GAME_MARKERS.test(segment));
  if (tail && !game) game = tail;
  if (provider && provider === game) provider = undefined;

  return { role: "slot", segments, provider, game, isGame: true };
}

/**
 * Slugs that are page furniture, not studio names. They appear in game routes of
 * nearly every casino, so treating them as a provider would produce false alarms.
 */
const ROUTE_WORDS = new Set([
  "casino", "slots", "games", "game", "play", "demo", "free", "fun", "real", "bonus",
  "live", "table", "jackpot", "jackpots", "new", "popular", "top", "best", "all",
  "mobile", "html5", "instant", "crash", "roulette", "blackjack", "poker", "baccarat",
  "keno", "lotto", "bingo", "dice", "mines", "plinko", "limbo", "wheel", "fish",
  "sweet", "book", "starburst", "gates", "olympus", "fruits", "fortune", "money"
]);

/**
 * Known game studios. The list is intentionally a *known-good* allowlist rather
 * than a blacklist: an unknown studio slug is reported as "no provider record
 * published for this name", which never turns into an accusation on its own.
 */
export const KNOWN_STUDIOS: Array<{ slug: string; name: string; url: string }> = [
  { slug: "netent", name: "NetEnt", url: "https://www.netent.com/" },
  { slug: "microgaming", name: "Microgaming", url: "https://www.microgaming.co.uk/" },
  { slug: "playngo", name: "Play'n GO", url: "https://www.playngo.com/" },
  { slug: "play-n-go", name: "Play'n GO", url: "https://www.playngo.com/" },
  { slug: "pragmaticplay", name: "Pragmatic Play", url: "https://www.pragmaticplay.com/" },
  { slug: "pragmatic-play", name: "Pragmatic Play", url: "https://www.pragmaticplay.com/" },
  { slug: "evolution", name: "Evolution", url: "https://www.evolution.com/" },
  { slug: "evolutiongaming", name: "Evolution", url: "https://www.evolution.com/" },
  { slug: "pushgaming", name: "Push Gaming", url: "https://www.pushgaming.com/" },
  { slug: "hacksaw", name: "Hacksaw Gaming", url: "https://hacksawgaming.com/" },
  { slug: "hacksawgaming", name: "Hacksaw Gaming", url: "https://hacksawgaming.com/" },
  { slug: "nolimitcity", name: "Nolimit City", url: "https://www.nolimitcity.com/" },
  { slug: "nolimit", name: "Nolimit City", url: "https://www.nolimitcity.com/" },
  { slug: "relaxgaming", name: "Relax Gaming", url: "https://www.relax-gaming.com/" },
  { slug: "relax", name: "Relax Gaming", url: "https://www.relax-gaming.com/" },
  { slug: "quickspin", name: "Quickspin", url: "https://quickspin.com/" },
  { slug: "yggdrasil", name: "Yggdrasil", url: "https://yggdrasilgaming.com/" },
  { slug: "redtiger", name: "Red Tiger", url: "https://www.redtiger.com/" },
  { slug: "red-tiger", name: "Red Tiger", url: "https://www.redtiger.com/" },
  { slug: "thunderkick", name: "Thunderkick", url: "https://www.thunderkick.com/" },
  { slug: "elk", name: "ELK Studios", url: "https://www.elk-studios.com/" },
  { slug: "elkstudios", name: "ELK Studios", url: "https://www.elk-studios.com/" },
  { slug: "blueprint", name: "Blueprint Gaming", url: "https://www.blueprintgaming.com/" },
  { slug: "blueprintgaming", name: "Blueprint Gaming", url: "https://www.blueprintgaming.com/" },
  { slug: "bigtimegaming", name: "Big Time Gaming", url: "https://www.bigtimegaming.com/" },
  { slug: "btg", name: "Big Time Gaming", url: "https://www.bigtimegaming.com/" },
  { slug: "betsoft", name: "Betsoft", url: "https://www.betsoft.com/" },
  { slug: "boominggames", name: "Booming Games", url: "https://boominggames.com/" },
  { slug: "wazdan", name: "Wazdan", url: "https://www.wazdan.com/" },
  { slug: "endorphina", name: "Endorphina", url: "https://endorphina.com/" },
  { slug: "amatic", name: "Amatic", url: "https://www.amatic.com/" },
  { slug: "novomatic", name: "Novomatic", url: "https://www.novomatic.com/" },
  { slug: "greentube", name: "Greentube", url: "https://www.greentube.com/" },
  { slug: "igrosoft", name: "Igrosoft", url: "https://igrosoft.com/" },
  { slug: "belatra", name: "Belatra", url: "https://belatra.com/" },
  { slug: "spinomenal", name: "Spinomenal", url: "https://spinomenal.com/" },
  { slug: "pgsoft", name: "PG Soft", url: "https://www.pgsoft.com/" },
  { slug: "pg-soft", name: "PG Soft", url: "https://www.pgsoft.com/" },
  { slug: "habanero", name: "Habanero", url: "https://www.habanerogaming.com/" },
  { slug: "habanerogaming", name: "Habanero", url: "https://www.habanerogaming.com/" },
  { slug: "playson", name: "Playson", url: "https://playson.com/" },
  { slug: "bgaming", name: "BGaming", url: "https://bgaming.com/" },
  { slug: "3oaks", name: "3 Oaks", url: "https://3oaks.com/" },
  { slug: "mancala", name: "Mancala Gaming", url: "https://mancalagaming.com/" },
  { slug: "turbogames", name: "Turbo Games", url: "https://turbogames.com/" },
  { slug: "avatarux", name: "AvatarUX", url: "https://avatarux.com/" },
  { slug: "fantasma", name: "Fantasma Games", url: "https://fantasmagames.com/" },
  { slug: "swintt", name: "Swintt", url: "https://swintt.com/" },
  { slug: "tomhorn", name: "Tom Horn", url: "https://tomhorngaming.com/" },
  { slug: "1x2gaming", name: "1X2 Gaming", url: "https://1x2gaming.com/" },
  { slug: "gamomat", name: "Gamomat", url: "https://www.gamomat.com/" },
  { slug: "merkur", name: "Merkur Gaming", url: "https://www.merkur-gaming.com/" },
  { slug: "merkur-gaming", name: "Merkur Gaming", url: "https://www.merkur-gaming.com/" },
  { slug: "edict", name: "Edict", url: "https://edict.by/" },
  { slug: "edictegaming", name: "Edict", url: "https://edict.by/" },
  { slug: "netgame", name: "NetGame", url: "https://netgame.com/" },
  { slug: "fugaso", name: "Fugaso", url: "https://fugaso.com/" },
  { slug: "fazi", name: "Fazi", url: "https://fazi.com/" },
  { slug: "smartsoft", name: "SmartSoft", url: "https://smartsoft.games/" },
  { slug: "mascot", name: "Mascot Gaming", url: "https://mascotgaming.com/" },
  { slug: "retrogames", name: "Retro Games", url: "https://retrogames.com/" },
  { slug: "true-lab", name: "TrueLab", url: "https://truelab.games/" },
  { slug: "truelab", name: "TrueLab", url: "https://truelab.games/" }
];

const STUDIO_INDEX = new Map(KNOWN_STUDIOS.map((studio) => [studio.slug, studio]));

/** Normalises a path slug so `play-n-go`, `playngo` and `Play n Go` agree. */
export function studioKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const STUDIO_BY_KEY = new Map<string, { slug: string; name: string; url: string }>();
for (const studio of KNOWN_STUDIOS) STUDIO_BY_KEY.set(studioKey(studio.slug), studio);

export function findStudio(name?: string): { slug: string; name: string; url: string } | undefined {
  if (!name) return undefined;
  const key = studioKey(name);
  if (!key) return undefined;
  return STUDIO_BY_KEY.get(key) ?? STUDIO_INDEX.get(name.toLowerCase());
}

/**
 * Brands whose games are routinely re-skinned by clones. A host that carries one
 * of these names in its path or title but is not the brand's own domain is the
 * pattern behind "fake slots" pages.
 */
export const BRANDED_GAME_BRANDS: Array<{ names: RegExp; domain: RegExp; label: string }> = [
  { names: /\b(?:book of dead|dead or alive|starburst|gonzo|fire joker|twisted sister)\b/i, domain: /playngo|netent/i, label: "Play'n GO / NetEnt classics" },
  { names: /\b(?:sweet bonanza|gates of olympus|the dog house|sugar rush|big bass)\b/i, domain: /pragmaticplay|pragmatic/i, label: "Pragmatic Play" },
  { names: /\b(?:money train|wanted dead|mental|tombstone|san quentin)\b/i, domain: /nolimit/i, label: "Nolimit City" },
  { names: /\b(?:razor shark|jammin jars|temple tumble|donuts)\b/i, domain: /pushgaming|push gaming/i, label: "Push Gaming" },
  { names: /\b(?:wild swarm|wanted dead or a wild|le bandit|stack em)\b/i, domain: /hacksaw/i, label: "Hacksaw Gaming" },
  { names: /\b(?:aviator|lucky jet|jetx|spaceman)\b/i, domain: /spribe|smartsoft|bgaming/i, label: "Crash games" },
  { names: /\b(?:crazy time|monopoly live|lightning roulette|dream catcher)\b/i, domain: /evolution/i, label: "Evolution live games" }
];

/** Human-readable game title: `sweet-bonanza` → `Sweet Bonanza`. */
export function gameTitle(slug?: string): string | undefined {
  if (!slug) return undefined;
  const cleaned = slug.replace(/\.(?:html?|php|aspx?)$/i, "").replace(/[-_]+/g, " ").trim();
  if (cleaned.length < 3) return undefined;
  return cleaned.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/**
 * Which known game does this slug name? Used only to attach a labelled brand
 * ("Pragmatic Play") to a page for the provider-mismatch check — never to accuse.
 */
export function brandedGame(slug?: string): { label: string; domain: RegExp } | undefined {
  if (!slug) return undefined;
  const readable = slug.replace(/[-_]+/g, " ").toLowerCase();
  return BRANDED_GAME_BRANDS.find((entry) => entry.names.test(readable));
}

/** True when a parsed provider slug is actually page furniture. */
export function isRouteWord(slug: string): boolean {
  return ROUTE_WORDS.has(slug.toLowerCase());
}
