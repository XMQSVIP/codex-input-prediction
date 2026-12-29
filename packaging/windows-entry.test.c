#include <assert.h>
#include <stdio.h>
#include "windows-entry.h"

int main(void) {
    PackageEntries entries = {0};
    assert(!chooseEntry(&entries));
    assert(desktopPath(L"app\\ChatGPT.exe"));
    assert(desktopPath(L".\\app/ChatGPT.exe"));
    assert(desktopPath(L"APP\\\\codex.EXE"));
    assert(!desktopPath(L"app\\resources\\codex.exe"));
    recordEntry(&entries,L"App",L"Codex",1);
    assert(sameText(chooseEntry(&entries),L"App"));
    recordEntry(&entries,L"app",L"app\\ChatGPT.exe",0);
    assert(entries.count == 1);
    recordEntry(&entries,L"Hidden",L"app\\ChatGPT.exe",0);
    assert(sameText(chooseEntry(&entries),L"App"));
    entries = (PackageEntries){0};
    recordEntry(&entries,L"Launcher",L"",0);
    assert(sameText(chooseEntry(&entries),L"Launcher"));
    recordEntry(&entries,L"Background",L"other.exe",0);
    assert(!chooseEntry(&entries));
    recordEntry(&entries,L"Launcher",L".\\app/ChatGPT.exe",0);
    assert(sameText(chooseEntry(&entries),L"Launcher"));
    recordEntry(&entries,L"Secondary",L"App/ChatGPT.exe",0);
    assert(!chooseEntry(&entries));
    recordEntry(&entries,L"Secondary",L"Localized title",1);
    assert(sameText(chooseEntry(&entries),L"Secondary"));
    wchar_t installed[] =
        L"OpenAI.Codex_2p2nqsd0c76g0\r\n"
        L"S|OpenAI.Codex_2p2nqsd0c76g0!App\r\n"
        L"M|App|app/ChatGPT.exe\r\n"
        L"M|Skydive|app/ChatGPT.exe\r\n"
        L"M|CodexChromeNativeHost|app\\resources\\plugins\\openai-bundled\\plugins\\chrome\\extension-host\\windows\\x64\\extension-host.exe\r\n"
        L"M|CodexCoreCommandRunner|app/resources/codex-command-runner.exe\r\n";
    entries = (PackageEntries){0};
    assert(parseEntries(installed,&entries) && entries.count == 4);
    assert(entries.entries[0].fromStart && entries.entries[0].desktop && entries.entries[1].desktop);
    assert(sameText(chooseEntry(&entries),L"App"));
    wchar_t noStart[] = L"OpenAI.Codex_real\nS|OpenAI.Codex_other!Skydive\nM|Skydive|app/ChatGPT.exe\nM|App|app/ChatGPT.exe";
    entries = (PackageEntries){0};
    assert(parseEntries(noStart,&entries));
    assert(!entries.entries[0].fromStart && sameText(chooseEntry(&entries),L"App"));
    wchar_t renamed[] = L"OpenAI.Codex_real\nS|OpenAI.Codex_real!Desktop\nM|App|app/ChatGPT.exe\nM|Desktop|app/ChatGPT.exe";
    entries = (PackageEntries){0};
    assert(parseEntries(renamed,&entries));
    assert(sameText(chooseEntry(&entries),L"Desktop"));
    puts("Windows entry selection tests passed");
}
