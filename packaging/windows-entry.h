// Combine package-scoped Start registrations and manifest applications by ID.
// An executable may be shared by multiple applications in the same package.
#include <wchar.h>
#include <wctype.h>

typedef struct {
    wchar_t id[128];
    int fromStart, desktop;
} PackageEntry;

typedef struct {
    PackageEntry entries[64];
    int count;
} PackageEntries;

static int sameText(const wchar_t *a, const wchar_t *b) {
    while (*a && *b && towlower(*a) == towlower(*b)) { a++; b++; }
    return !*a && !*b;
}

static int desktopPath(const wchar_t *path) {
    wchar_t normalized[512];
    size_t n = 0;
    while (*path && n < 511) {
        wchar_t c = *path++;
        if (c == '/') c = L'\\';
        if (c == L'\\' && n && normalized[n-1] == c) continue;
        normalized[n++] = c;
    }
    if (*path) return 0;
    normalized[n] = 0;
    const wchar_t *p = normalized;
    while (*p == L'\\' || (p[0] == '.' && p[1] == L'\\')) p++;
    return sameText(p,L"app\\ChatGPT.exe") || sameText(p,L"app\\Codex.exe");
}

static void recordEntry(PackageEntries *table, const wchar_t *id, const wchar_t *detail, int fromStart) {
    if (!*id || wcslen(id) >= 128 || wcspbrk(id,L"!|\\/\r\n")) return;
    int i = 0;
    while (i < table->count && !sameText(table->entries[i].id,id)) i++;
    if (i >= 64) return;
    PackageEntry *entry = &table->entries[i];
    if (i == table->count) {
        wcscpy(entry->id,id);
        table->count++;
    }
    if (fromStart) entry->fromStart = 1;
    else if (desktopPath(detail)) entry->desktop = 1;
}

static const wchar_t *chooseEntry(const PackageEntries *table) {
    if (table->count == 1) return table->entries[0].id;
    int best = 0;
    const wchar_t *winner = NULL;
    for (int i = 0; i < table->count; i++) {
        const PackageEntry *e = &table->entries[i];
        // App and Skydive may share app/ChatGPT.exe. Prefer the published
        // Start entry, then the desktop path. If Start is unavailable use
        // App as a tie breaker only among verified desktop entries.
        int rank = e->fromStart * 4 + e->desktop * 2 + (e->desktop && sameText(e->id,L"App"));
        if (rank > best) { best = rank; winner = e->id; }
        else if (rank == best) winner = NULL;
    }
    return winner;
}

// The first line identifies the package. Subsequent lines are either
// S|<full AppUserModelId> or M|<application ID>|<relative executable>.
static int parseEntries(wchar_t *data, PackageEntries *table) {
    wchar_t *state = NULL;
    wchar_t *family = wcstok(data,L"\r\n",&state);
    if (!family || wcslen(family) <= 13 || wcslen(family) >= 128) return 0;
    wchar_t prefix[14];
    wmemcpy(prefix,family,13);
    prefix[13] = 0;
    if (!sameText(prefix,L"OpenAI.Codex_")) return 0;
    for (wchar_t *s = wcstok(NULL,L"\r\n",&state); s; s = wcstok(NULL,L"\r\n",&state)) {
        if (!wcsncmp(s,L"S|",2)) {
            wchar_t *sep = wcschr(s+2,L'!');
            if (!sep) continue;
            *sep = 0;
            if (sameText(s+2,family)) recordEntry(table,sep+1,L"",1);
        } else if (!wcsncmp(s,L"M|",2)) {
            wchar_t *sep = wcschr(s+2,L'|');
            if (!sep) continue;
            *sep = 0;
            recordEntry(table,s+2,sep+1,0);
        }
    }
    return family == data;
}
