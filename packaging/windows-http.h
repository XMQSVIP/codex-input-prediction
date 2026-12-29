#include <winhttp.h>

#define HTTP_RESULT (WM_APP + 11)
#define JSON_LIMIT (96 * 1024)
typedef struct {
    DWORD owner;
    int id;
    wchar_t url[4096], key[4096], thread[40];
    DWORD length, status;
    char body[JSON_LIMIT + 1];
} Query;
static LONG activeRequests;

static BOOL getJSON(Query *q) {
    wchar_t host[256], path[4096], headers[4400], type[128];
    URL_COMPONENTS parts = { .dwStructSize = sizeof(parts), .lpszHostName = host,
        .dwHostNameLength = ARRAYSIZE(host), .lpszUrlPath = path, .dwUrlPathLength = ARRAYSIZE(path) };
    // WinHttpCrackUrl includes the query in the path when no extra-info buffer is provided.
    if (!WinHttpCrackUrl(q->url, 0, 0, &parts) || !parts.dwHostNameLength) return FALSE;
    BOOL secure = parts.nScheme == INTERNET_SCHEME_HTTPS;
    if (!secure && (parts.nScheme != INTERNET_SCHEME_HTTP ||
        (_wcsicmp(host, L"localhost") && wcscmp(host,L"127.0.0.1") &&
         wcscmp(host,L"::1") && wcscmp(host,L"[::1]")))) return FALSE;
    BOOL ok = FALSE;
    HINTERNET session = WinHttpOpen(L"CodexInputPrediction/1", WINHTTP_ACCESS_TYPE_NO_PROXY,
                                   WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) return FALSE;
    WinHttpSetTimeouts(session, 3000, 3000, 3000, 5000);
    HINTERNET conn = WinHttpConnect(session, host, parts.nPort, 0);
    HINTERNET req = conn ? WinHttpOpenRequest(conn, L"GET", path, NULL, NULL, NULL,
                          WINHTTP_FLAG_ESCAPE_DISABLE | (secure ? WINHTTP_FLAG_SECURE : 0)) : NULL;
    DWORD disabled = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
    if (!req || !WinHttpSetOption(req, WINHTTP_OPTION_DISABLE_FEATURE, &disabled, sizeof(disabled))) goto done;
    if (*q->key) swprintf(headers, ARRAYSIZE(headers),
        L"Accept: application/json\r\nAuthorization: Bearer %ls\r\nthread-id: %ls\r\n", q->key, q->thread);
    else wcscpy(headers, L"Accept: application/json\r\n");
    if (!WinHttpSendRequest(req, headers, (DWORD)-1, NULL, 0, 0, 0) || !WinHttpReceiveResponse(req, NULL)) goto done;
    DWORD size = sizeof(q->status);
    if (!WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                            NULL, &q->status, &size, NULL) || q->status != 200) goto done;
    size = sizeof(type);
    if (!WinHttpQueryHeaders(req, WINHTTP_QUERY_CONTENT_TYPE, NULL, type, &size, NULL) ||
        _wcsnicmp(type, L"application/json", 16)) goto done;
    while (q->length <= JSON_LIMIT) {
        DWORD n;
        if (!WinHttpReadData(req, q->body + q->length, sizeof(q->body) - q->length, &n)) break;
        if (!n) { ok = TRUE; break; }
        q->length += n;
    }
done:
    SecureZeroMemory(headers, sizeof(headers));
    if (req) WinHttpCloseHandle(req);
    if (conn) WinHttpCloseHandle(conn);
    WinHttpCloseHandle(session);
    return ok;
}

static DWORD WINAPI fetchJSON(void *arg) {
    Query *q = arg;
    if (!getJSON(q)) q->length = 0;
    SecureZeroMemory(q->key, sizeof(q->key));
    if (!PostThreadMessageW(q->owner, HTTP_RESULT, 0, (LPARAM)q)) free(q);
    InterlockedDecrement(&activeRequests);
    return 0;
}
