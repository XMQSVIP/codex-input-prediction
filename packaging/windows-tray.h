// All shell calls run on the launcher thread. The reader only posts status IDs.
enum { TRAY_CLICK = WM_APP + 1, TRAY_STATUS };
enum { CONNECTING, CONNECTED, ENHANCED, FALLBACK, DISABLED, DELAYED, UPDATE };
static const wchar_t *states[] = {
    L"正在连接 Codex…", L"已连接 · 增强优先", L"最近一次 · 增强模式",
    L"最近一次 · 普通模式 5.3", L"最近一次 · 供应商已关闭预测", L"尚未连接 · 请检查桌面版本"
};
static NOTIFYICONDATAW tray;
static UINT taskbarCreated;
static int currentState;
static BOOL hasUpdate;

static void refreshIcon(DWORD action) {
    swprintf(tray.szTip, ARRAYSIZE(tray.szTip), L"%ls\n%ls%ls", title, states[currentState],
             hasUpdate ? L"\n有可用更新" : L"");
    if (Shell_NotifyIconW(action, &tray) && action == NIM_ADD) {
        tray.uVersion = NOTIFYICON_VERSION_4;
        Shell_NotifyIconW(NIM_SETVERSION, &tray);
    }
}

static void showMenu(HWND window) {
    HMENU menu = CreatePopupMenu();
    if (!menu) return;
    AppendMenuW(menu, MF_GRAYED, 0, title);
    AppendMenuW(menu, MF_GRAYED, 0, states[currentState]);
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_GRAYED, 0, L"Tab 填入草稿 · Esc 忽略");
    AppendMenuW(menu, MF_GRAYED, 0, L"Ctrl + Alt + P 切换当前窗口的预测");
    AppendMenuW(menu, MF_GRAYED, 0, L"退出 Codex 时自动关闭");
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING, 1, hasUpdate ? L"有新版本 · 打开下载页…" : L"查看发行版本…");
    POINT point;
    GetCursorPos(&point);
    SetForegroundWindow(window);
    UINT choice = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN,
                                 point.x, point.y, 0, window, NULL);
    PostMessageW(window, WM_NULL, 0, 0);
    DestroyMenu(menu);
    if (choice == 1)
        ShellExecuteW(NULL, L"open", L"https://github.com/XMQSVIP/codex-input-prediction/releases",
                      NULL, NULL, SW_SHOWNORMAL);
}

static LRESULT CALLBACK trayProc(HWND window, UINT message, WPARAM id, LPARAM event) {
    if (taskbarCreated && message == taskbarCreated) {
        refreshIcon(NIM_ADD);
        return 0;
    }
    switch (message) {
        case TRAY_CLICK:
            if (LOWORD(event) == WM_CONTEXTMENU || LOWORD(event) == NIN_SELECT ||
                LOWORD(event) == NIN_KEYSELECT) showMenu(window);
            return 0;
        case TRAY_STATUS:
            if (id == UPDATE) hasUpdate = TRUE;
            else if (id < ARRAYSIZE(states)) currentState = (int)id;
            refreshIcon(NIM_MODIFY);
            return 0;
        case WM_TIMER:
            if (id == 1) {
                KillTimer(window, 1);
                if (!ready) {
                    currentState = DELAYED;
                    refreshIcon(NIM_MODIFY);
                    errorBox(L"尚未连接，请检查桌面版本，并确认没有其他 Codex 实例。");
                }
            }
            return 0;
        case WM_DESTROY:
            Shell_NotifyIconW(NIM_DELETE, &tray);
            return 0;
    }
    return DefWindowProcW(window, message, id, event);
}

static BOOL createTray(HINSTANCE instance) {
    WNDCLASSW wc = { .lpfnWndProc=trayProc, .hInstance=instance, .lpszClassName=L"CodexPredictionTray" };
    if (!RegisterClassW(&wc)) return FALSE;
    tray.hWnd = CreateWindowExW(WS_EX_TOOLWINDOW, wc.lpszClassName, title, WS_POPUP,
                                 0, 0, 0, 0, NULL, NULL, instance, NULL);
    if (!tray.hWnd) return FALSE;
    taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
    tray.cbSize = sizeof(tray);
    tray.uID = 1;
    tray.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
    tray.uCallbackMessage = TRAY_CLICK;
    tray.hIcon = LoadImageW(instance, MAKEINTRESOURCEW(1), IMAGE_ICON,
                             GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_SHARED);
    if (!tray.hIcon) return FALSE;
    refreshIcon(NIM_ADD);
    SetTimer(tray.hWnd, 1, 40000, NULL);
    return TRUE;
}

static DWORD waitWithTray(HANDLE *jobs) {
    for (;;) {
        DWORD result = MsgWaitForMultipleObjects(2, jobs, FALSE, INFINITE, QS_ALLINPUT);
        if (result != WAIT_OBJECT_0 + 2) return result;
        MSG msg;
        while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
