import type { BookCreationDraft } from "@actalk/inkos-core";

/**
 * Pure state helpers for the book create form:
 * - defaults + language-specific defaults
 * - sessionStorage + module-level cache persistence for form/input drafts
 * - dirty-field protection when applying AI drafts or project language defaults
 * - draft equality helpers used to avoid redundant state updates
 *
 * All functions are side-effect free apart from explicit storage access, so
 * they can be unit tested without React or a DOM.
 */

export type BookCreateLanguage = "zh" | "en";

export interface BookCreateFormState {
  readonly title: string;
  readonly genre: string;
  readonly platform: string;
  readonly targetChapters: string;
  readonly chapterWordCount: string;
  readonly brief: string;
}

export type BookCreateFormField = keyof BookCreateFormState;

export interface PlatformOption {
  readonly value: string;
  readonly label: string;
}

export interface PersistedBookCreateFormDraft {
  readonly form: BookCreateFormState;
  readonly dirtyFields: ReadonlyArray<BookCreateFormField>;
  readonly defaultLanguage: BookCreateLanguage;
}

export const BOOK_CREATE_FORM_STORAGE_KEY = "inkos.book-create.form.v1";
export const BOOK_CREATE_INPUT_STORAGE_KEY = "inkos.book-create.input.v1";

const BOOK_CREATE_FORM_FIELDS: ReadonlyArray<BookCreateFormField> = [
  "title",
  "genre",
  "platform",
  "targetChapters",
  "chapterWordCount",
  "brief",
];

const PLATFORMS_ZH: ReadonlyArray<PlatformOption> = [
  { value: "tomato", label: "番茄小说" },
  { value: "qidian", label: "起点中文网" },
  { value: "feilu", label: "飞卢" },
  { value: "other", label: "其他" },
];

const PLATFORMS_EN: ReadonlyArray<PlatformOption> = [
  { value: "royal-road", label: "Royal Road" },
  { value: "kindle-unlimited", label: "Kindle Unlimited" },
  { value: "scribble-hub", label: "Scribble Hub" },
  { value: "other", label: "Other" },
];

export function normalizeProjectLanguage(value: unknown): BookCreateLanguage {
  return value === "en" ? "en" : "zh";
}

export function pickValidValue(current: string, available: ReadonlyArray<string>): string {
  if (current && available.includes(current)) {
    return current;
  }
  return available[0] ?? "";
}

export function defaultChapterWordsForLanguage(language: BookCreateLanguage): string {
  return language === "en" ? "2000" : "3000";
}

export function platformOptionsForLanguage(language: BookCreateLanguage): ReadonlyArray<PlatformOption> {
  return language === "en" ? PLATFORMS_EN : PLATFORMS_ZH;
}

export function defaultBookCreateForm(language: BookCreateLanguage): BookCreateFormState {
  return {
    title: "",
    genre: "",
    platform: platformOptionsForLanguage(language)[0]?.value ?? "other",
    targetChapters: "200",
    chapterWordCount: defaultChapterWordsForLanguage(language),
    brief: "",
  };
}

/**
 * Empty form used before the project language is known. Defaults are applied
 * once `/project` resolves (or fails), so an English project never gets stuck
 * with the Chinese first-frame defaults.
 */
export function createEmptyBookCreateForm(): BookCreateFormState {
  return {
    title: "",
    genre: "",
    platform: "",
    targetChapters: "",
    chapterWordCount: "",
    brief: "",
  };
}

export function areBookCreateFormsEqual(a: BookCreateFormState, b: BookCreateFormState): boolean {
  return a.title === b.title
    && a.genre === b.genre
    && a.platform === b.platform
    && a.targetChapters === b.targetChapters
    && a.chapterWordCount === b.chapterWordCount
    && a.brief === b.brief;
}

function toDirtySet(
  dirtyFields?: ReadonlySet<BookCreateFormField> | ReadonlyArray<BookCreateFormField>,
): ReadonlySet<BookCreateFormField> {
  if (!dirtyFields) return new Set<BookCreateFormField>();
  return dirtyFields instanceof Set
    ? dirtyFields
    : new Set<BookCreateFormField>(dirtyFields);
}

export interface ApplyLanguageDefaultsOptions {
  readonly language: BookCreateLanguage;
  /** Language whose defaults were previously applied to `form`. */
  readonly previousLanguage?: BookCreateLanguage;
  /** Fields the user edited explicitly; they are never overwritten. */
  readonly dirtyFields?: ReadonlySet<BookCreateFormField> | ReadonlyArray<BookCreateFormField>;
}

/**
 * Applies language-dependent defaults without touching user-edited fields or
 * values the AI draft supplied (only empty values, invalid platforms, or the
 * previous language's default word count are replaced).
 */
export function applyLanguageDefaultsToForm(
  form: BookCreateFormState,
  options: ApplyLanguageDefaultsOptions,
): BookCreateFormState {
  const { language } = options;
  const previousLanguage = options.previousLanguage ?? language;
  const dirty = toDirtySet(options.dirtyFields);
  const platformValues = platformOptionsForLanguage(language).map((option) => option.value);

  const patch: Partial<Record<BookCreateFormField, string>> = {};

  if (!dirty.has("platform") && !platformValues.includes(form.platform)) {
    const picked = pickValidValue(form.platform, platformValues);
    if (picked !== form.platform) patch.platform = picked;
  }

  if (!dirty.has("targetChapters") && !form.targetChapters.trim()) {
    patch.targetChapters = "200";
  }

  if (!dirty.has("chapterWordCount")) {
    const current = form.chapterWordCount.trim();
    const nextDefault = defaultChapterWordsForLanguage(language);
    const previousDefault = defaultChapterWordsForLanguage(previousLanguage);
    if (!current || current === previousDefault) {
      if (form.chapterWordCount !== nextDefault) patch.chapterWordCount = nextDefault;
    }
  }

  if (Object.keys(patch).length === 0) {
    return form;
  }
  return { ...form, ...patch };
}

export interface ApplyDraftToFormOptions {
  readonly language: BookCreateLanguage;
  /** Fields the user edited explicitly; they are never overwritten. */
  readonly dirtyFields?: ReadonlySet<BookCreateFormField> | ReadonlyArray<BookCreateFormField>;
}

/**
 * Fills form fields from an AI creation draft. Only fields the user has not
 * edited (per `dirtyFields`) are filled; edited fields and the existing brief
 * wording are kept intact.
 */
export function applyDraftToFormFields(
  current: BookCreateFormState,
  draft: BookCreationDraft,
  options: ApplyDraftToFormOptions,
): BookCreateFormState {
  const dirty = toDirtySet(options.dirtyFields);
  const platformValues = platformOptionsForLanguage(options.language).map((option) => option.value);
  const draftBrief = [
    draft.blurb,
    draft.worldPremise,
    draft.protagonist,
    draft.conflictCore,
    draft.volumeOutline,
  ].filter((part): part is string => Boolean(part?.trim())).join("\n\n");

  const patch: Partial<Record<BookCreateFormField, string>> = {};

  if (!dirty.has("title")) {
    const title = draft.title?.trim();
    if (title) patch.title = title;
  }
  if (!dirty.has("genre")) {
    const genre = draft.genre?.trim();
    if (genre) patch.genre = genre;
  }
  if (!dirty.has("platform")) {
    const candidate = draft.platform?.trim() || current.platform;
    const picked = pickValidValue(candidate, platformValues);
    if (picked && picked !== current.platform) patch.platform = picked;
  }
  if (!dirty.has("targetChapters") && draft.targetChapters) {
    patch.targetChapters = String(draft.targetChapters);
  }
  if (!dirty.has("chapterWordCount") && draft.chapterWordCount) {
    patch.chapterWordCount = String(draft.chapterWordCount);
  }
  if (!dirty.has("brief") && draftBrief) {
    patch.brief = draftBrief;
  }

  if (Object.keys(patch).length === 0) {
    return current;
  }
  return { ...current, ...patch };
}

// ── Stable deep equality for creation drafts ────────────────────────────────

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = stableValue(record[key]);
    }
    return sorted;
  }
  return value;
}

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(stableValue(value)) ?? "";
  } catch {
    return "";
  }
}

/** Deep comparison used to skip redundant `setDraft` calls on focus refresh. */
export function areCreationDraftsEqual(
  a: BookCreationDraft | null | undefined,
  b: BookCreationDraft | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return stableStringify(a) === stableStringify(b);
}

export function isBookCreateRouteHash(hash: string): boolean {
  const path = String(hash ?? "").replace(/^#\/?/, "").split("?")[0]!.replace(/\/+$/, "");
  return path === "book/new" || path === "book/new/form";
}

// ── sessionStorage + module-level cache ─────────────────────────────────────

function getSessionStorageSafe(): Storage | null {
  try {
    const storage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

const formStoreCache: {
  loaded: boolean;
  persisted: PersistedBookCreateFormDraft | null;
} = {
  loaded: false,
  persisted: null,
};

const inputStoreCache: {
  loaded: boolean;
  value: string;
} = {
  loaded: false,
  value: "",
};

function parseFormState(value: unknown): BookCreateFormState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const hasKnownField = BOOK_CREATE_FORM_FIELDS.some((field) => typeof record[field] === "string");
  if (!hasKnownField) return null;
  const read = (field: BookCreateFormField): string => (
    typeof record[field] === "string" ? record[field] as string : ""
  );
  return {
    title: read("title"),
    genre: read("genre"),
    platform: read("platform"),
    targetChapters: read("targetChapters"),
    chapterWordCount: read("chapterWordCount"),
    brief: read("brief"),
  };
}

function parsePersistedDraft(value: unknown): PersistedBookCreateFormDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const form = parseFormState(record.form);
  if (!form) return null;
  const knownFields = new Set<string>(BOOK_CREATE_FORM_FIELDS);
  const dirtyFields = Array.isArray(record.dirtyFields)
    ? Array.from(new Set(
        record.dirtyFields.filter(
          (field): field is BookCreateFormField => typeof field === "string" && knownFields.has(field),
        ),
      ))
    : [];
  return {
    form,
    dirtyFields,
    defaultLanguage: record.defaultLanguage === "en" ? "en" : "zh",
  };
}

/** Reads the persisted form draft once, then serves it from the module cache. */
export function loadBookCreateFormDraft(): PersistedBookCreateFormDraft | null {
  if (formStoreCache.loaded) {
    return formStoreCache.persisted;
  }
  let parsed: PersistedBookCreateFormDraft | null = null;
  const storage = getSessionStorageSafe();
  try {
    const raw = storage?.getItem(BOOK_CREATE_FORM_STORAGE_KEY);
    if (raw) {
      parsed = parsePersistedDraft(JSON.parse(raw));
      if (!parsed) storage?.removeItem(BOOK_CREATE_FORM_STORAGE_KEY);
    }
  } catch {
    parsed = null;
  }
  formStoreCache.loaded = true;
  formStoreCache.persisted = parsed;
  return parsed;
}

export function saveBookCreateFormDraft(
  form: BookCreateFormState,
  dirtyFields: ReadonlySet<BookCreateFormField> | ReadonlyArray<BookCreateFormField> = [],
  defaultLanguage: BookCreateLanguage = "zh",
): PersistedBookCreateFormDraft {
  const persisted: PersistedBookCreateFormDraft = {
    form: {
      title: form.title,
      genre: form.genre,
      platform: form.platform,
      targetChapters: form.targetChapters,
      chapterWordCount: form.chapterWordCount,
      brief: form.brief,
    },
    dirtyFields: Array.from(new Set(dirtyFields)),
    defaultLanguage: normalizeProjectLanguage(defaultLanguage),
  };
  formStoreCache.loaded = true;
  formStoreCache.persisted = persisted;
  try {
    getSessionStorageSafe()?.setItem(BOOK_CREATE_FORM_STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // Quota or disabled storage: the module cache still survives route switches.
  }
  return persisted;
}

export function clearBookCreateFormDraft(): void {
  formStoreCache.loaded = true;
  formStoreCache.persisted = null;
  try {
    getSessionStorageSafe()?.removeItem(BOOK_CREATE_FORM_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function loadBookCreateInput(): string {
  if (inputStoreCache.loaded) {
    return inputStoreCache.value;
  }
  let value = "";
  try {
    value = getSessionStorageSafe()?.getItem(BOOK_CREATE_INPUT_STORAGE_KEY) ?? "";
  } catch {
    value = "";
  }
  inputStoreCache.loaded = true;
  inputStoreCache.value = value;
  return value;
}

export function saveBookCreateInput(input: string): void {
  inputStoreCache.loaded = true;
  inputStoreCache.value = input;
  try {
    const storage = getSessionStorageSafe();
    if (!storage) return;
    if (input) {
      storage.setItem(BOOK_CREATE_INPUT_STORAGE_KEY, input);
    } else {
      storage.removeItem(BOOK_CREATE_INPUT_STORAGE_KEY);
    }
  } catch {
    // Quota or disabled storage: module cache still holds the draft.
  }
}

export function clearBookCreateInput(): void {
  saveBookCreateInput("");
}

/**
 * Clears the in-memory caches without touching sessionStorage. Intended for
 * tests and for resetting the store when a different project is loaded.
 */
export function resetBookCreateFormStoreCache(): void {
  formStoreCache.loaded = false;
  formStoreCache.persisted = null;
  inputStoreCache.loaded = false;
  inputStoreCache.value = "";
}
