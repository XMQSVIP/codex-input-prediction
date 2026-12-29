#include <windows.h>
#include <appmodel.h>
#include <commdlg.h>
#include <shellapi.h>
#include <stdio.h>
#include <wchar.h>

static const wchar_t *title = L"Codex 输入预测";
static volatile LONG ready;
static int errorBox(const wchar_t *msg) {
    MessageBoxW(NULL, msg, title, MB_OK | MB_ICONWARNING);
    return 1;
}

static int systemError(const wchar_t *stage, const wchar_t *path, DWORD code) {
    wchar_t reason[512] = {0}, message[1024];
    FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL,
                   code, 0, reason, 512, NULL);
    swprintf(message, 1024, L"%ls（Windows 错误 %lu）\n%ls\n%ls", stage, code, reason, path);
    return errorBox(message);
}

static HANDLE start(const wchar_t *file, wchar_t *cmd, HANDLE in, HANDLE out, HANDLE err) {
    STARTUPINFOW si = { .cb = sizeof(si) };
    PROCESS_INFORMATION pi;
    if (out) {
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = in;
        si.hStdOutput = out;
        si.hStdError = err;
    }
    if (!CreateProcessW(file, cmd, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi))
        return NULL;
    CloseHandle(pi.hThread);
    return pi.hProcess;
}

#include "windows-tray.h"
#include "windows-runtime.h"

#include "windows-entry.h"

// Write only package-scoped metadata as bounded UTF-16, independent of the
// console code page. A missing Start menu or manifest does not block the other.
static int discoverPackage(const wchar_t *ps, wchar_t *data, PackageEntries *entries) {
    wchar_t cmd[3072];
    swprintf(cmd, ARRAYSIZE(cmd), L"\"%ls\" -NoLogo -NoProfile -NonInteractive -Command \""
        L"$ErrorActionPreference='Stop';try {"
        L"$p=Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1;"
        L"if (!$p) {exit 20};"
        L"$family=$p.PackageFamilyName;$rows=@($family);"
        L"try {foreach ($s in (Get-StartApps)) {"
        L"if ($s.AppID -like ($family+'!*')) {$rows+=('S|'+$s.AppID)}"
        L"}} catch {};"
        L"try {$m=Get-AppxPackageManifest -Package $p.PackageFullName;"
        L"foreach ($a in $m.Package.Applications.Application) {"
        L"$rows+=('M|'+$a.Id+'|'+$a.Executable)"
        L"}} catch {};"
        L"$bytes=[Text.Encoding]::Unicode.GetBytes(($rows -join [Environment]::NewLine));"
        L"if ($bytes.Length -gt 32766) {exit 22};"
        L"[Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length);exit 0"
        L"} catch {exit $_.Exception.HResult}\"",ps);

    SECURITY_ATTRIBUTES sa = {sizeof(sa),NULL,TRUE};
    HANDLE reader,writer;
    if (!CreatePipe(&reader,&writer,&sa,65536))
        return systemError(L"无法创建应用列表管道",ps,GetLastError());
    SetHandleInformation(reader,HANDLE_FLAG_INHERIT,0);
    HANDLE nullDevice = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                    &sa, OPEN_EXISTING, 0, NULL);
    HANDLE proc = nullDevice == INVALID_HANDLE_VALUE ? NULL : start(ps,cmd,nullDevice,writer,nullDevice);
    DWORD err = proc ? 0 : GetLastError();
    if (nullDevice != INVALID_HANDLE_VALUE) CloseHandle(nullDevice);
    CloseHandle(writer);
    if (!proc) {
        CloseHandle(reader);
        return systemError(L"无法查询商店应用",ps,err);
    }
    DWORD code = 1, n = 0;
    DWORD wait = WaitForSingleObject(proc,20000);
    if (wait == WAIT_OBJECT_0) GetExitCodeProcess(proc,&code);
    CloseHandle(proc);
    if (!code) ReadFile(reader,data,32766,&n,NULL);
    CloseHandle(reader);
    if (wait != WAIT_OBJECT_0) return errorBox(L"读取 Codex 应用列表超时。");
    if (code == 20) return 20;
    if (code) return systemError(L"读取 Codex 应用列表失败",ps,code);
    data[n/sizeof(wchar_t)] = 0;
    if (!n || !parseEntries(data,entries)) return errorBox(L"未能读取 Codex 应用包标识。");
    return 0;
}

static int activatePackage(const wchar_t *self) {
    wchar_t ps[MAX_PATH], cmd[2048], data[16384];
    if (!GetSystemDirectoryW(ps,MAX_PATH) || wcscat_s(ps,MAX_PATH,L"\\WindowsPowerShell\\v1.0\\powershell.exe"))
        return errorBox(L"无法定位 Windows PowerShell。");
    PackageEntries entries = {0};
    int result = discoverPackage(ps,data,&entries);
    if (result) return result;
    const wchar_t *id = chooseEntry(&entries);
    if (!id) {
        wchar_t info[1024];
        swprintf(info,ARRAYSIZE(info),L"无法确定 Codex 桌面入口。应用包 %ls，候选数量 %d。",data,entries.count);
        for (int i=0;i<entries.count && i<5;i++) {
            wcscat(info,L"\n");
            wcscat(info,entries.entries[i].id);
        }
        return errorBox(info);
    }
    // Pass dynamic values as environment data rather than PowerShell syntax.
    swprintf(cmd,ARRAYSIZE(cmd),L"\"%ls\" -NoLogo -NoProfile -NonInteractive -Command \""
        L"$ErrorActionPreference='Stop';try {"
        L"Invoke-CommandInDesktopPackage -PackageFamilyName $env:PREDICTION_FAMILY -AppId $env:PREDICTION_APP_ID "
        L"-Command $env:PREDICTION_LAUNCHER -Args '--codex-package' -PreventBreakaway;"
        L"exit 0} catch {exit $_.Exception.HResult}\"",ps);
    if (!SetEnvironmentVariableW(L"PREDICTION_FAMILY",data) ||
        !SetEnvironmentVariableW(L"PREDICTION_APP_ID",id) ||
        !SetEnvironmentVariableW(L"PREDICTION_LAUNCHER",self))
        return systemError(L"无法传递启动信息",self,GetLastError());
    HANDLE proc = start(ps,cmd,NULL,NULL,NULL);
    DWORD err = proc ? 0 : GetLastError();
    SetEnvironmentVariableW(L"PREDICTION_LAUNCHER",NULL);
    SetEnvironmentVariableW(L"PREDICTION_APP_ID",NULL);
    SetEnvironmentVariableW(L"PREDICTION_FAMILY",NULL);
    if (!proc) return systemError(L"无法启动 Windows PowerShell",ps,err);
    DWORD code = 1;
    DWORD wait = WaitForSingleObject(proc,30000);
    if (wait == WAIT_OBJECT_0) GetExitCodeProcess(proc,&code);
    CloseHandle(proc);
    if (wait != WAIT_OBJECT_0) return errorBox(L"等待 Windows 启动应用包超时。");
    if (!code) return 0;
    wchar_t msg[512];
    swprintf(msg,ARRAYSIZE(msg),L"Windows 应用包启动失败（0x%08lX）。\n桌面入口 %ls!%ls",code,data,id);
    return errorBox(msg);
}

static BOOL packageDesktop(wchar_t *app) {
    wchar_t root[MAX_PATH], family[MAX_PATH];
    UINT32 n = MAX_PATH;
    if (GetCurrentPackageFamilyName(&n,family) != ERROR_SUCCESS ||
        _wcsnicmp(family,L"OpenAI.Codex_",13)) return FALSE;
    n = MAX_PATH;
    if (GetCurrentPackagePath(&n,root) != ERROR_SUCCESS || n > MAX_PATH - 24) return FALSE;
    const wchar_t *names[] = { L"ChatGPT.exe", L"Codex.exe" };
    for (int i=0;i<2;i++) {
        swprintf(app,MAX_PATH,L"%ls\\app\\%ls",root,names[i]);
        if (GetFileAttributesW(app) != INVALID_FILE_ATTRIBUTES) return TRUE;
    }
    return FALSE;
}

static BOOL chooseDesktop(wchar_t *app) {
    app[0]=0;
    OPENFILENAMEW picker = { .lStructSize=sizeof(picker), .lpstrFile=app, .nMaxFile=MAX_PATH,
        .lpstrFilter=L"Codex 桌面版\0Codex.exe;ChatGPT.exe\0\0", .lpstrTitle=L"请选择 Codex 桌面程序",
        .Flags=OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR };
    return GetOpenFileNameW(&picker);
}

int WINAPI wWinMain(HINSTANCE h, HINSTANCE prev, PWSTR args, int show) {
    wchar_t app[MAX_PATH], self[MAX_PATH], cmd[2048];
    DWORD len = GetModuleFileNameW(NULL,self,MAX_PATH);
    if (!len) return systemError(L"无法确定启动器路径", L"", GetLastError());
    if (len >= MAX_PATH) return errorBox(L"请将启动器移到较短的路径。");
    if (!packageDesktop(app)) {
        if (wcsstr(args,L"--codex-package")) return errorBox(L"未能确认 Codex 应用包身份或桌面路径。");
        int result = activatePackage(self);
        if (result != 20) return result;
        if (!chooseDesktop(app)) return 0;
    }
    HANDLE browserIn, browserOut;
    if (!CreatePipe(&browserIn,&toDesktop,NULL,0) || !CreatePipe(&fromDesktop,&browserOut,NULL,0))
        return systemError(L"无法创建本地管道", L"", GetLastError());
    if (!SetHandleInformation(browserIn,HANDLE_FLAG_INHERIT,HANDLE_FLAG_INHERIT) ||
        !SetHandleInformation(browserOut,HANDLE_FLAG_INHERIT,HANDLE_FLAG_INHERIT))
        return systemError(L"无法传递桌面管道", L"", GetLastError());
    swprintf(cmd,2048,L"\"%ls\" --remote-debugging-pipe --remote-debugging-io-pipes=%u,%u",
        app,HandleToULong(browserIn),HandleToULong(browserOut));
    HANDLE desktop = start(app,cmd,NULL,NULL,NULL);
    DWORD desktopError = desktop ? 0 : GetLastError();
    CloseHandle(browserIn);
    CloseHandle(browserOut);
    if (!desktop) return systemError(L"无法启动 Codex 桌面版", app, desktopError);
    if (!createTray(h)) return systemError(L"无法创建托盘图标", self, GetLastError());
    HANDLE worker = CreateThread(NULL,4*1024*1024,runtimeThread,NULL,STACK_SIZE_PARAM_IS_A_RESERVATION,NULL);
    if (!worker) return systemError(L"无法创建预测线程", self, GetLastError());
    HANDLE jobs[] = {desktop,worker};
    DWORD result = waitWithTray(jobs);
    DWORD waitError = result == WAIT_FAILED ? GetLastError() : 0;
    DestroyWindow(tray.hWnd);
    if (result == WAIT_FAILED) return systemError(L"无法等待桌面进程", app, waitError);
    DWORD exitCode;
    if (result == WAIT_OBJECT_0 + 1 && GetExitCodeThread(worker, &exitCode) && exitCode) {
        wchar_t reason[256];
        swprintf(reason, 256, L"内置预测引擎意外退出（0x%08lX）。", exitCode);
        return errorBox(reason);
    }
    if (!ready) return errorBox(L"未连接。请完全退出 Codex 后再试。");
    return 0;
}
