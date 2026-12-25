/*
 * Helpers both apps share, and on the lobby kiosk's first paint.
 *
 * So whatever this module imports, the kiosk downloads, whether or not it calls
 * the function that needed it. That is why `cn` and tailwind-merge live in
 * `src/lib/cn.ts` instead; see the note there before adding an import here.
 */

/**
 * Short confirmation buzz on check-in (Journey 1 asks for a haptic pulse).
 * Silently no-ops on iOS Safari and anywhere the Vibration API is absent.
 */
export function haptic(pattern: number | number[] = 12): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & { vibrate?: (p: number | number[]) => boolean };
  try {
    // Stryker disable next-line OptionalChaining: the catch below answers a
    // browser with no `vibrate` exactly as this does — silently — so calling it
    // unguarded refuses nothing the guard would let through. It is here so the
    // absence reads as expected rather than as a thrown error somebody chased.
    nav.vibrate?.(pattern);
  } catch {
    /* Vibration is a nicety, never a failure path. */
  }
}

/* -------------------------------------------------------------------------- */
/* Roster search                                                               */
/* -------------------------------------------------------------------------- */

/*
 * Name matching for the roster search bar.
 *
 * A counselor at the door is typing a name they just heard, on a phone
 * keyboard, at a student who is already walking past. Five things are forgiven,
 * cheapest check first:
 *
 * 1. Case and accents — "jose" finds "José García", and so does "José".
 * 2. Position — substring, not prefix: "ma" finds both "Marcus Lee" and
 *    "Ana Martinez", and "lee" finds "Marcus Lee" without the first name.
 * 3. Punctuation and spacing — nobody agrees how a name is punctuated between
 *    Planning Center, a parent's handwriting and a phone keyboard, so "obrien"
 *    finds "O'Brien", "mary jane" finds "Mary-Jane", and "delacruz" finds
 *    "de la Cruz".
 * 4. Typos — "Marcs" and "Mracus" both find "Marcus Lee", but only once the
 *    query is long enough for a typo to still mean one person (see
 *    `editBudget`).
 * 5. The pinyin ü — "Lu", "Lv" and "Lyu" are one surname spelled three legal
 *    ways, and they find each other (see `UMLAUT_VOWELS`).
 */

/** Combining marks left over from NFD: "é" -> "e" + U+0301 -> "e". */
const COMBINING_MARKS = /[̀-ͯ]/g;
/**
 * Apostrophes close up instead of splitting, so "O'Brien" and "obrien" reach
 * the same string. Covers the curly ones a phone keyboard substitutes silently.
 */
const APOSTROPHES = /['‘’ʼ`´]/g;
/**
 * Everything that is not a letter, digit or script mark is a word gap.
 * `\p{M}` is kept because in scripts other than Latin the marks are part of the
 * letter, not decoration on top of it — dropping them would shred the name.
 */
const SEPARATORS = /[^\p{L}\p{N}\p{M}]+/gu;

/**
 * Canonical comparison form: lowercase, unaccented, single-spaced words.
 * Idempotent, so it is safe to run over an already-normalized string.
 */
export function normalizeForSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(APOSTROPHES, '')
    .replace(SEPARATORS, ' ')
    .trim();
}

/**
 * Word gaps are advisory. Matching happens on the gapless form so that a query
 * never has to guess whether a name is "Mary Jane", "Mary-Jane" or "MaryJane" —
 * and so that a missing space is not itself a typo the search has to spend a
 * character of its budget on.
 */
function compact(normalized: string): string {
  return normalized.replace(/ /g, '');
}

/** A name in both the forms matching needs: word gaps kept, and taken out. */
interface SearchKey {
  normalized: string;
  compact: string;
}

/**
 * Both forms of one name, computed once ever.
 *
 * The normalization is not expensive; doing it four hundred times per keystroke
 * is. `matches` is called for every student on every character typed, and
 * `rank` asks the same question again of the given name and the surname — so a
 * roster of four hundred children costs upwards of a thousand `NFD`
 * normalizations and four thousand regex passes per letter, over a set of
 * strings that has not changed since the roster loaded. It was 47ms of a 148ms
 * keystroke on the lobby kiosk; see docs/kiosk-performance.md.
 *
 * A cache and not a precomputed field on the row, because the roster is not the
 * only caller — the students page, the RSVP manager and the predictive roster
 * all match against strings they hold in different shapes — and a cache fixes
 * every one of them without changing what a row is.
 *
 * Cleared wholesale when it gets big rather than evicted one entry at a time.
 * The working set is a roster and the prefixes somebody has typed, which is
 * thousands at most; the cap is only here so that a kiosk left running for a
 * month cannot turn a search box into a memory leak. Correctness does not
 * depend on the cache at all — a miss simply does the work.
 */
const SEARCH_KEY_CACHE = new Map<string, SearchKey>();
const SEARCH_KEY_CACHE_MAX = 4096;

function searchKeyOf(value: string): SearchKey {
  const held = SEARCH_KEY_CACHE.get(value);
  if (held) return held;
  const normalized = normalizeForSearch(value);
  const key: SearchKey = { normalized, compact: compact(normalized) };
  // Stryker disable next-line ConditionalExpression,EqualityOperator: the cap is
  // a memory bound, not a correctness one — clearing early, late or never
  // changes how much the tab holds and nothing a caller can read back. See the
  // comment above: a miss simply does the work.
  if (SEARCH_KEY_CACHE.size >= SEARCH_KEY_CACHE_MAX) SEARCH_KEY_CACHE.clear();
  // Stryker disable next-line CallExpression: same argument the other way. A
  // cache that never records anything is a cache that always misses, and a
  // miss recomputes the identical key.
  SEARCH_KEY_CACHE.set(value, key);
  return key;
}

/**
 * How many typos to forgive, by query length.
 *
 * Short queries stay strict on purpose: at three characters a single edit
 * reaches a large share of any roster, which reads as a search that has stopped
 * working rather than one being helpful. "z" has to keep meaning the letter z.
 */
function editBudget(length: number): number {
  if (length < 4) return 0;
  if (length < 7) return 1;
  return 2;
}

/**
 * Beyond this, skip the typo pass. Names are short; the guard is here because
 * the search filters untrusted Firestore documents, where a "name" can be ten
 * thousand characters and the quadratic pass below would be felt.
 */
const FUZZY_MAX_LENGTH = 64;

/*
 * The pinyin ü, which is three legal spellings of one surname.
 *
 * Mandarin distinguishes u from ü, but a passport may not: since 2012 China's
 * exit-and-entry offices print 吕 as LYU, before that some printed LU and others
 * LV, and a Chinese keyboard types it as `lv` because that is the key the input
 * method uses for ü. All four reach Tally, because a name gets into Planning
 * Center from a passport, a parent's form and a sibling's older record, and
 * those three do not agree. Same story for nü — 女 — as NU, NV and NYU.
 *
 * The umlaut itself needs nothing: `normalizeForSearch` already folds "Lü" and
 * "Lǚ" onto "lu". What survives it are the *letters* — `lyu` and `lv` — and
 * they are what breaks. A counselor typing a whole name got away with it by
 * accident, because "luchen" is one edit from "lyuchen" and the typo budget
 * covered it. Typing the surname alone did not: "lu" is two characters, its
 * budget is zero, and Lyu Chen was simply not on the list. "nv" found nobody at
 * all — not Nu Wang, not Nyu Wang.
 *
 * So `l` and `n` before this vowel are interchangeable. The trailing letters are
 * untouched, which covers lüe and nüe (`lue`/`lve`/`lyue`) without a second
 * table. J, Q, X and Y are deliberately absent: they never pair with a plain u,
 * so `ju` can only ever have meant jü and there is nothing to disambiguate.
 */
const UMLAUT_ONSET = /^([ln])(yu|[uv])/;
const UMLAUT_VOWELS = ['u', 'v', 'yu'];
/**
 * Two ambiguous words in one query is already a stretch; the cap is here so a
 * pathological query cannot make the roster pass exponential.
 */
const MAX_UMLAUT_VARIANTS = 8;

/**
 * The same query spelled every other legal way, compacted and ready to match.
 * Empty — the overwhelmingly common case — when nothing in the query is a
 * ü-syllable, and the whole variant pass then costs nothing.
 */
function umlautVariants(normalized: string): string[] {
  const words = normalized.split(' ');
  // Word-initial only: the ambiguity is an onset. "Alvarez" contains `lv` and
  // is not a spelling of anybody's Lü.
  let forms: string[][] = [words];
  for (let index = 0; index < words.length; index += 1) {
    const found = UMLAUT_ONSET.exec(words[index]!);
    if (!found) continue;
    const rest = words[index]!.slice(found[0].length);
    const alternates = UMLAUT_VOWELS.filter((vowel) => vowel !== found[2]).map(
      (vowel) => `${found[1]}${vowel}${rest}`,
    );
    forms = forms.concat(
      forms.flatMap((form) =>
        alternates.map((alternate) => form.map((word, at) => (at === index ? alternate : word))),
      ),
    );
    if (forms.length > MAX_UMLAUT_VARIANTS) break;
  }
  // `forms[0]` is the query as typed, which the caller already has.
  return forms.slice(1).map((form) => compact(form.join(' ')));
}

/**
 * Where each word of `normalized` begins once the spaces are taken out.
 *
 * Variants match at a word start and nowhere else, but matching happens on the
 * gapless form so that "lyuchen" still finds "Lyu Chen". Carrying the offsets is
 * how both hold at once.
 */
function wordStarts(normalized: string): number[] {
  const starts: number[] = [];
  let offset = 0;
  let pending = true;
  for (let index = 0; index < normalized.length; index += 1) {
    if (normalized[index] === ' ') {
      pending = true;
      continue;
    }
    if (pending) {
      starts.push(offset);
      pending = false;
    }
    offset += 1;
  }
  return starts;
}

export interface SearchMatcher {
  /** True when the query has no searchable characters, so everything matches. */
  readonly isEmpty: boolean;
  matches(searchName: string): boolean;
  /**
   * How well a name matches, for ordering results. Lower is better; `matches`
   * decides membership and this decides position. See {@link MatchRank}.
   */
  rank(student: { firstName: string; lastName: string; searchName: string }): number;
}

/**
 * Why a result is in the list, which is also the order a counselor expects it.
 *
 * Typing "ma" because Maya is at the front of the queue returned Aisha Rahman,
 * Amara Osei, Chloe Bergman, Fatima Nasser and Hana Yamamoto first — five names
 * that contain "ma" somewhere inside a surname — and put Maya eighth, half of
 * her below the fold. Every one of those is a legitimate match, so the fix is
 * not to match less; it is to rank, and to keep A-Z inside each band so the
 * list is still predictable.
 */
const MatchRank = {
  givenNamePrefix: 0,
  lastNamePrefix: 1,
  contained: 2,
  /** Only the typo pass could place it, so it goes last. */
  approximate: 3,
} as const;

/**
 * A band, spelled exactly, then the same band reached through a ü variant.
 *
 * Typing "lu" should still put Lu Chen above Lyu Chen — one of them is what was
 * typed — but both belong above everybody whose surname merely contains "lu".
 * Interleaving beats a flat penalty: it keeps *why* a row matched as the primary
 * key and demotes only within that reason.
 */
function rankOf(band: number, viaVariant: boolean): number {
  return band * 2 + (viaVariant ? 1 : 0);
}

const MATCH_EVERYTHING: SearchMatcher = {
  isEmpty: true,
  matches: () => true,
  rank: () => rankOf(MatchRank.givenNamePrefix, false),
};

/** Which of the four reasons placed this student, for one spelling of the query. */
function bandFor(
  student: { firstName: string; lastName: string; searchName: string },
  needle: string,
): number {
  if (searchKeyOf(student.firstName).compact.startsWith(needle)) {
    return MatchRank.givenNamePrefix;
  }
  if (searchKeyOf(student.lastName).compact.startsWith(needle)) {
    return MatchRank.lastNamePrefix;
  }
  if (searchKeyOf(student.searchName).compact.includes(needle)) {
    return MatchRank.contained;
  }
  return MatchRank.approximate;
}

/**
 * Builds a reusable predicate for one query.
 *
 * This is the form the roster should use: the query-side normalization and the
 * edit budget are computed once, not once per student per keystroke. There is
 * no debounce anywhere above it, so this pass runs against the whole roster on
 * every character typed.
 */
export function createSearchMatcher(query: string): SearchMatcher {
  const needle = compact(normalizeForSearch(query));
  if (!needle) return MATCH_EVERYTHING;

  const budget = needle.length <= FUZZY_MAX_LENGTH ? editBudget(needle.length) : 0;
  const variants = umlautVariants(normalizeForSearch(query));

  /*
   * One answer per student per query.
   *
   * `rank` is a pure function of the student and the query, and this matcher is
   * one query — so a repeat question has one answer and it is worth keeping.
   * Not a micro-optimization: both callers rank *from inside a sort
   * comparator*, so a list of n matches asks this O(n log n) times rather than
   * n, and every one of those calls does up to three prefix tests over three
   * normalized names.
   *
   * Weak, so a roster that is replaced between keystrokes — every refetch mints
   * new objects — is not held alive by the matcher that happened to be current
   * when it arrived.
   */
  const ranked = new WeakMap<object, number>();

  return {
    isEmpty: false,
    matches(searchName: string): boolean {
      const { normalized, compact: haystack } = searchKeyOf(searchName);
      if (haystack.includes(needle)) return true;
      // A variant is a different spelling, not a different name, so it is
      // checked before the typo pass and is not charged against its budget.
      if (variants.length > 0) {
        const starts = wordStarts(normalized);
        for (const variant of variants) {
          for (const start of starts) {
            if (haystack.startsWith(variant, start)) return true;
          }
        }
      }
      if (budget === 0 || haystack.length > FUZZY_MAX_LENGTH) return false;
      return approximatelyIncludes(haystack, needle, budget);
    },
    rank(student): number {
      const held = ranked.get(student);
      if (held !== undefined) return held;

      let answer = rankOf(MatchRank.approximate, false);
      const band = bandFor(student, needle);
      if (band !== MatchRank.approximate) {
        answer = rankOf(band, false);
      } else {
        for (const variant of variants) {
          const alternate = bandFor(student, variant);
          if (alternate !== MatchRank.approximate) {
            answer = rankOf(alternate, true);
            break;
          }
        }
      }

      // Stryker disable next-line CallExpression: `rank` is a pure function of
      // the student and this query, so a memo that records nothing answers
      // every repeat question with the same number it just computed. The memo
      // is here for the sort comparators that ask O(n log n) times.
      ranked.set(student, answer);
      return answer;
    },
  };
}

/** One-shot form of {@link createSearchMatcher}, for a single comparison. */
export function matchesQuery(searchName: string, query: string): boolean {
  return createSearchMatcher(query).matches(searchName);
}

/**
 * The three rolling rows, allocated once for the life of the tab.
 *
 * This function runs for every student the plain substring pass missed, on
 * every keystroke — four hundred children is twelve hundred typed arrays per
 * letter, all of them garbage by the time the letter has painted. That is
 * invisible on a laptop and it is not on a Raspberry Pi, where it was a
 * measurable part of a keystroke that had grown to 136ms.
 *
 * Safe to share because the search is synchronous and single-threaded: there is
 * no await inside this function and nothing else on the main thread can be
 * inside it at the same time. They grow to fit the longest name seen and never
 * shrink, which is bounded by `FUZZY_MAX_LENGTH` — the guard above this is what
 * stops a ten-thousand-character "name" from a Firestore document sizing them.
 */
let dpTwoBack = new Uint16Array(0);
let dpPrev = new Uint16Array(0);
let dpRow = new Uint16Array(0);

/**
 * Is `needle` within `budget` edits of *some window* of `text`?
 *
 * Damerau-Levenshtein, with two adjustments for this being a substring search
 * rather than a whole-string comparison:
 *
 * - Row zero stays at zero, so the needle may start at any offset in the text
 *   for free. Typing "marcs" should not be charged for the "lee" it never got
 *   to, nor for the four names ahead of it in a full roster string.
 * - The answer is the smallest value in the final row — the best window wins.
 *
 * Adjacent transpositions cost one edit rather than two, because swapping two
 * letters ("Mracus") is how a name gets mistyped at speed.
 */
function approximatelyIncludes(text: string, needle: string, budget: number): boolean {
  const m = needle.length;
  const n = text.length;
  // Even a perfect alignment has to account for the length difference.
  if (m - budget > n) return false;

  if (dpRow.length < n + 1) {
    dpTwoBack = new Uint16Array(n + 1);
    dpPrev = new Uint16Array(n + 1);
    dpRow = new Uint16Array(n + 1);
  }
  // Three rolling rows: the transposition rule reaches two rows back.
  let twoBack = dpTwoBack;
  let prev = dpPrev;
  let row = dpRow;
  // Row 0 is all zeroes — that is what buys the needle a free start offset —
  // and a reused buffer is only zero if it is made so. `row` needs no clearing:
  // every cell of it is assigned before it is read.
  prev.fill(0, 0, n + 1);

  for (let i = 1; i <= m; i += 1) {
    row[0] = i;
    let best = i;
    for (let j = 1; j <= n; j += 1) {
      const same = needle[i - 1] === text[j - 1];
      let cost = prev[j - 1]! + (same ? 0 : 1); // substitute (or free match)
      const deletion = prev[j]! + 1;
      if (deletion < cost) cost = deletion;
      const insertion = row[j - 1]! + 1;
      if (insertion < cost) cost = insertion;
      if (i > 1 && j > 1 && needle[i - 1] === text[j - 2] && needle[i - 2] === text[j - 1]) {
        const transposition = twoBack[j - 2]! + 1;
        if (transposition < cost) cost = transposition;
      }
      row[j] = cost;
      if (cost < best) best = cost;
    }
    /*
     * A row wholly over budget never comes back under it. A cell only copies or
     * adds to the row behind, and a transposition adds one to the row behind
     * that, whose cheapest cell can be at most one below this row's. So the many
     * names nothing like what was typed go after the needle's first few letters
     * rather than all of them.
     */
    // Stryker disable next-line ConditionalExpression: a short cut to the
    // answer the final row would have given anyway.
    if (best > budget) return false;
    // Rotate: this row becomes `prev`, and the row before it becomes `twoBack`.
    const recycled = twoBack;
    twoBack = prev;
    prev = row;
    row = recycled;
  }

  // `prev` is the final row after the last rotation.
  for (let j = 0; j <= n; j += 1) {
    if (prev[j]! <= budget) return true;
  }
  return false;
}

/*
 * The grade helpers used to live here — `ordinalGrade`, `gradeName`,
 * `gradeDescription`, `gradeLabel`, `gradeSentence`, `NO_GRADE`. They moved to
 * `lib/grades.ts` when they stopped being string formatting and became
 * translation: "9th" is an English ordinal that no other language builds the
 * same way, so the suffix is an ICU `selectordinal` now and each function
 * takes the catalogue.
 */

/** Stable "AB" avatar initials. */
export function initials(firstName: string, lastName: string): string {
  return `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase();
}

/** Formats US-ish phone numbers for display, passing anything else through. */
export function formatPhone(raw: string | null): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  return raw;
}

/**
 * What a phone field should hold after a keystroke: digits, grouped XXX-XXX-XXXX.
 *
 * Formatting as the number is typed rather than on blur is what makes the field
 * refuse letters visibly — a stray character never lands, so there is nothing to
 * correct later and nothing for the server to reject after a round trip.
 *
 * A leading `1` is a country code, not the first digit of an area code, so the
 * eleventh digit drops it: pasting `+1 (555) 010-0123` and typing `15550100123`
 * both settle on `555-010-0123`. Past that the number is US-shaped by
 * construction — ten digits, and extra ones are ignored rather than appended,
 * because there is no grouping this could give them that would be right.
 */
export function formatPhoneInput(raw: string): string {
  let digits = raw.replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('1')) digits = digits.slice(1);
  digits = digits.slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/**
 * One collator, built once, for every name comparison in the app.
 *
 * `localeCompare(other, undefined, { sensitivity: 'base' })` has to resolve
 * those options into a collator on every single call, and this comparator runs
 * inside every sort of every list of people Tally draws. On the lobby kiosk it
 * was the most expensive function in the whole application by a factor of three
 * — 101ms of a profile whose next entry was 37ms — because a search sorts its
 * matches on every keystroke. Hoisting it is behaviour-for-behaviour identical
 * and costs nothing anywhere else.
 *
 * `undefined` locale on purpose: the browser's, which is the reader's.
 */
const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });

/** Han characters, the ones `Intl.Collator` cannot file under a letter. */
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

/** A letter the collator can file under, which is what the eye scans for. */
const LATIN = /[A-Za-z]/u;

/**
 * The romanized keys `nameSortKey` has already read back, by `searchName`.
 *
 * It is asked from inside a sort comparator, so twice per comparison rather than
 * once per person: five hundred names written in Han cost some nine thousand
 * rounds of splitting and re-joining per sort, 3.4ms against 0.07ms for the same
 * list in Latin, and the roster sorts on every keystroke. The names a key was
 * read from are held beside it, so an entry only ever answers for exactly them.
 */
const ROMANIZED_KEYS = new Map<
  string,
  { firstName: string; lastName: string | undefined; key: string }
>();

/**
 * What to file a person under, when their name is not written in letters.
 *
 * `Intl.Collator` orders Hanzi by stroke or by pinyin depending on the locale,
 * and in either case it puts *all* of them together — before the Latin names in
 * a `zh` collation, after them in an `en` one. Neither is a list a counselor can
 * scan: 蔡秉洲 belongs between Bergman and Chen, which is where a person looking
 * for them would go.
 *
 * Doing that means romanizing the name, and romanizing means a dictionary close
 * to a megabyte — which is exactly what `functions/src/names/pinyin.ts` refuses
 * to put in a bundle. So the server has already done it: `searchName` is
 * `buildSearchName(firstName, lastName)` with the romanizations appended, the
 * canonical reading first. This reads that first appended token back. A name
 * with no Chinese in it costs one failed regexp, which is nearly every name.
 *
 * **Only a name with nothing Latin in it needs any of that.** Planning Center
 * writes a child with a nickname as `Vera “章依彤” Chang`, and that composite is
 * what `firstName` holds — so the row prints *Vera* first, in the heavy weight,
 * and Vera is the word a counselor scanning the column lands on. Filing her
 * under the romanization put her between Austin and Cici, in the C's, with
 * nothing on the row to say why; the list read as unsorted to everyone holding
 * it. The romanization is for the names that print no Latin at all, where there
 * is no leading word to scan and any letter is better than none.
 *
 * Falls back to the name itself — a student written before the backfill ran, or
 * one whose `searchName` the client rebuilt a moment ago and the trigger has
 * not yet widened. They file under Han for a second, which is where they were.
 */
export function nameSortKey(person: {
  firstName: string;
  lastName?: string;
  searchName?: string;
}): string {
  // One condition rather than two guards, because there is one question: a
  // name files under itself unless it is written in Han and nothing else.
  if (LATIN.test(person.firstName) || !HAN.test(person.firstName)) return person.firstName;

  const { firstName, lastName, searchName } = person;
  if (!searchName) return firstName;
  const held = ROMANIZED_KEYS.get(searchName);
  if (held && held.firstName === firstName && held.lastName === lastName) return held.key;

  /*
   * Which token the romanization is, by position: `searchName` opens with the
   * name itself — `buildSearchName` in `@/types` — and the server appends to
   * it. So the first token past the name is the canonical reading, and the
   * Latin surname sitting inside the name is not mistaken for it. The count
   * repeats that function's own whitespace collapsing rather than importing
   * it: this module is in the kiosk's bundle and carries no dependencies.
   */
  const tokens = searchName.split(' ');
  const name = `${firstName} ${lastName ?? ''}`.trim().replace(/\s+/g, ' ').split(' ');
  const romanized = tokens[name.length];
  const key = romanized !== undefined && !HAN.test(romanized) ? romanized : firstName;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: a memory
  // bound and not a correctness one, as in `searchKeyOf` above.
  if (ROMANIZED_KEYS.size >= SEARCH_KEY_CACHE_MAX) ROMANIZED_KEYS.clear();
  // Stryker disable next-line CallExpression: a miss recomputes the same key.
  ROMANIZED_KEYS.set(searchName, { firstName, lastName, key });
  return key;
}

/**
 * One ordering key for every list of students in the app: given name first.
 *
 * It used to be surname-first here and given-name-first in the student
 * directory (which orders on `searchName`), while every row in both printed
 * "Given Surname" in a single weight. So neither list could be scanned by its
 * own key: a counselor with Marcus in front of them read down the leading word
 * of a surname-sorted column — Maya, Andre, Chloe, Ruby, Marcus — and found no
 * order at all, then either thumbed all twenty-four rows or fell back to
 * typing, which is the escape hatch rather than the path.
 *
 * Given name won because it is the token both lists already print first, it is
 * how a counselor holds a student in mind, and adopting it re-sorted only one
 * of the two lists. `StudentRow` sets the surname a step back so the scan has
 * something to land on.
 */
export function sortByName<
  T extends { lastName: string; firstName: string; searchName?: string },
>(a: T, b: T): number {
  return (
    NAME_COLLATOR.compare(nameSortKey(a), nameSortKey(b)) ||
    NAME_COLLATOR.compare(a.lastName, b.lastName)
  );
}

/**
 * Whether two arrays hold the very same items in the same order.
 *
 * This is what lets a memo hand back its previous array instead of a fresh one
 * that says exactly the same thing. Several derivations in Tally are keyed on a
 * ticking clock, and almost every tick selects the same objects — but a `.filter`
 * or `.sort` mints a new array anyway, and everything downstream treats the new
 * identity as news. Identity comparison is enough because the inputs being
 * selected from are themselves identity-stable (see `DataProvider`'s calendar):
 * an item that genuinely changed arrives as a new object and fails this check.
 */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** Splits an array into the items that pass a predicate and those that do not. */
export function partition<T>(items: readonly T[], predicate: (item: T) => boolean): [T[], T[]] {
  const pass: T[] = [];
  const fail: T[] = [];
  for (const item of items) (predicate(item) ? pass : fail).push(item);
  return [pass, fail];
}

/*
 * `joinList` used to live here — "Friday, Sunday and Wednesday", hand-rolled.
 * Every caller now goes through `Intl.ListFormat`, which knows that a Chinese
 * list is joined with 、 and 和 rather than commas and "and". Nothing is left
 * to keep.
 */
