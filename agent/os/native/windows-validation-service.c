/*
 * Native Windows SCM fixture for the fixed manifest validation Worker.
 * Build and register only in the approved disposable Windows guest. This
 * binary never registers a service, creates accounts, or launches a command
 * chosen by caller input. It is not a sandbox for an App or a generic Worker.
 */
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0a00
#include <windows.h>
#include <wchar.h>
#include <stdio.h>

#define CAP 1024
#define ENV_CAP 8192
#define JOB_STOP_TIMEOUT 10000
static wchar_t service_name[] = L"AgentOsFixtureWorker";
static SERVICE_STATUS_HANDLE status_handle;
static HANDLE stop_event;

static void status(DWORD state, DWORD error) {
    SERVICE_STATUS value = {0};
    value.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
    value.dwCurrentState = state;
    if (state == SERVICE_RUNNING) value.dwControlsAccepted = SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN;
    value.dwWin32ExitCode = error;
    if (state == SERVICE_START_PENDING || state == SERVICE_STOP_PENDING) {
        value.dwCheckPoint = 1;
        value.dwWaitHint = JOB_STOP_TIMEOUT;
    }
    SetServiceStatus(status_handle, &value);
}

static DWORD WINAPI request_stop(DWORD command, DWORD event, LPVOID data, LPVOID context) {
    (void)event; (void)data; (void)context;
    if (command == SERVICE_CONTROL_STOP || command == SERVICE_CONTROL_SHUTDOWN) {
        SetEvent(stop_event);
        return NO_ERROR;
    }
    return command == SERVICE_CONTROL_INTERROGATE ? NO_ERROR : ERROR_CALL_NOT_IMPLEMENTED;
}

static int dedicated_unprivileged_user(void) {
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 0;
    union { TOKEN_USER record; unsigned char bytes[1024]; } user;
    DWORD used;
    BOOL ok = GetTokenInformation(token, TokenUser, &user, sizeof(user), &used);
    CloseHandle(token);
    if (!ok || IsWellKnownSid(user.record.User.Sid, WinLocalSystemSid) || IsWellKnownSid(user.record.User.Sid, WinLocalServiceSid) ||
        IsWellKnownSid(user.record.User.Sid, WinNetworkServiceSid)) return 0;
    BYTE sid[SECURITY_MAX_SID_SIZE];
    DWORD size = sizeof(sid);
    BOOL member = TRUE;
    return CreateWellKnownSid(WinBuiltinAdministratorsSid, NULL, sid, &size) && CheckTokenMembership(NULL, sid, &member) && !member;
}

static int plain_path(const wchar_t *path, int directory) {
    /* Check every ancestor, not just the basename, for reparse points. The
     * separately reviewed ACL must prevent another writer from replacing paths. */
    wchar_t copy[CAP];
    if (path[0] == L'\0' || path[1] != L':' || path[2] != L'\\' || wcschr(path, L'"') || wcscpy_s(copy, CAP, path)) return 0;
    for (wchar_t *next = copy + 3; (next = wcschr(next, L'\\')) != NULL; ++next) {
        *next = L'\0';
        DWORD parent = GetFileAttributesW(copy);
        *next = L'\\';
        if (parent == INVALID_FILE_ATTRIBUTES || !(parent & FILE_ATTRIBUTE_DIRECTORY) || (parent & FILE_ATTRIBUTE_REPARSE_POINT)) return 0;
    }
    DWORD actual = GetFileAttributesW(copy);
    return actual != INVALID_FILE_ATTRIBUTES && !(actual & FILE_ATTRIBUTE_REPARSE_POINT) && ((actual & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory;
}

static int append_var(wchar_t *env, size_t *offset, const wchar_t *key, const wchar_t *value) {
    if (*offset >= ENV_CAP - 1) return 0;
    int count = _snwprintf_s(env + *offset, ENV_CAP - *offset, _TRUNCATE, L"%ls=%ls", key, value);
    if (count < 0 || (size_t)count + *offset + 1 >= ENV_CAP) return 0;
    *offset += (size_t)count + 1;
    return 1;
}

static int child_environment(wchar_t *env, const wchar_t *workspace, const wchar_t *cwd) {
    wchar_t windows[CAP];
    UINT count = GetSystemWindowsDirectoryW(windows, CAP);
    if (!count || count >= CAP || !plain_path(windows, 1)) return 0;
    size_t offset = 0;
    if (!append_var(env, &offset, L"AGENT_ENV_FILE", L"none") || !append_var(env, &offset, L"AGENT_OS_VALIDATOR_MAX_PARALLEL", L"1") ||
        !append_var(env, &offset, L"HOME", workspace) || !append_var(env, &offset, L"LOCALAPPDATA", workspace) ||
        !append_var(env, &offset, L"PATH", cwd) || !append_var(env, &offset, L"SystemRoot", windows) ||
        !append_var(env, &offset, L"TEMP", workspace) || !append_var(env, &offset, L"TMP", workspace) ||
        !append_var(env, &offset, L"USERPROFILE", workspace) || !append_var(env, &offset, L"WINDIR", windows) ||
        !append_var(env, &offset, L"WORKSPACE_ROOT", workspace)) return 0;
    env[offset] = L'\0';
    return 1;
}

static DWORD worker(void) {
    wchar_t base[CAP], node[CAP], entry[CAP], store[CAP], workspace[CAP], cmd[CAP * 4], env[ENV_CAP];
    DWORD length = GetModuleFileNameW(NULL, base, CAP);
    if (!length || length >= CAP - 1 || !plain_path(base, 0)) return ERROR_INVALID_NAME;
    wchar_t *name = wcsrchr(base, L'\\');
    if (!name || wcscmp(name + 1, L"agent-os-fixture-worker.exe")) return ERROR_INVALID_NAME;
    *name = L'\0';
    if (_snwprintf_s(node, CAP, _TRUNCATE, L"%ls\\node.exe", base) < 0 ||
        _snwprintf_s(entry, CAP, _TRUNCATE, L"%ls\\runtime\\bin\\agent-os-catalog.js", base) < 0 ||
        _snwprintf_s(store, CAP, _TRUNCATE, L"%ls\\store", base) < 0 ||
        _snwprintf_s(workspace, CAP, _TRUNCATE, L"%ls\\work space", base) < 0 ||
        !plain_path(node, 0) || !plain_path(entry, 0) || !plain_path(store, 1) || !plain_path(workspace, 1)) return ERROR_FILE_NOT_FOUND;
    if (_snwprintf_s(cmd, CAP * 4, _TRUNCATE, L"\"%ls\" \"%ls\" \"%ls\" worker", node, entry, store) < 0 ||
        !child_environment(env, workspace, base)) return ERROR_INVALID_DATA;

    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (!job) return GetLastError();
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    limits.BasicLimitInformation.ActiveProcessLimit = 2; /* one daemon and one trusted validation child */
    DWORD result = ERROR_PROCESS_ABORTED;
    if (WaitForSingleObject(stop_event, 0) == WAIT_OBJECT_0) {
        CloseHandle(job);
        return NO_ERROR;
    }
    if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
        STARTUPINFOW startup = {0}; startup.cb = sizeof(startup);
        PROCESS_INFORMATION process = {0};
        if (CreateProcessW(node, cmd, NULL, NULL, FALSE, CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
                env, workspace, &startup, &process)) {
            if (AssignProcessToJobObject(job, process.hProcess) && ResumeThread(process.hThread) != (DWORD)-1) {
                HANDLE watched[] = { stop_event, process.hProcess };
                status(SERVICE_RUNNING, NO_ERROR); /* created, not application health */
                DWORD trigger = WaitForMultipleObjects(2, watched, FALSE, INFINITE);
                if (trigger == WAIT_OBJECT_0) {
                    status(SERVICE_STOP_PENDING, NO_ERROR);
                    if (TerminateJobObject(job, ERROR_OPERATION_ABORTED) && WaitForSingleObject(process.hProcess, JOB_STOP_TIMEOUT) == WAIT_OBJECT_0) result = NO_ERROR;
                }
            } else TerminateProcess(process.hProcess, ERROR_OPERATION_ABORTED);
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
    }
    CloseHandle(job);
    return result;
}

static void WINAPI service_main(DWORD argc, wchar_t **argv) {
    (void)argv;
    status_handle = RegisterServiceCtrlHandlerExW(service_name, request_stop, NULL);
    if (!status_handle) return;
    status(SERVICE_START_PENDING, NO_ERROR);
    if (argc != 1 || !dedicated_unprivileged_user()) {
        status(SERVICE_STOPPED, ERROR_ACCESS_DENIED);
        return;
    }
    status(SERVICE_STOPPED, worker());
}

int wmain(int argc, wchar_t **argv) {
    (void)argv;
    if (argc != 1) return ERROR_INVALID_PARAMETER;
    stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!stop_event) return (int)GetLastError();
    SERVICE_TABLE_ENTRYW table[] = { { service_name, service_main }, { NULL, NULL } };
    BOOL ok = StartServiceCtrlDispatcherW(table);
    DWORD error = ok ? NO_ERROR : GetLastError();
    CloseHandle(stop_event);
    return (int)error;
}
