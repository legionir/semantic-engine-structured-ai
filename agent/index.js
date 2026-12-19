"use strict";

/*
|--------------------------------------------------------------------------
| The runtime's public surface for the web server (plan A1)
|--------------------------------------------------------------------------
|
| web/server reaches into agent/ through this one module (plus the runtime
| object it is handed), so the server's dependency on the runtime is a
| list that can be read and kept short, not 49 deep paths.
|
| Every entry is a lazy getter: the module is required on first use,
| exactly like the in-function requires it replaces. Loading this file
| loads nothing, so the server can require it at the top without pulling
| the runtime in early or creating a require cycle.
|--------------------------------------------------------------------------
*/

const MODULES = {
    config: "./config",
    ProcessEnvironment: "./config/ProcessEnvironment",
    RunProjectAccess: "./runtime/RunProjectAccess",
    ConsoleAuth: "./config/ConsoleAuth",
    AgentOsCatalog: "./os/CatalogView",
    AgentOsCoreResources: "./os/CoreResources",
    AgentOsNotes: "./os/Notes",
    AgentOsAppearance: "./os/theme/Appearance",
    AgentOsOwnerDesktop: "./os/OwnerDesktop",
    AgentOsValidation: "./os/ValidationView",
    AgentOsProjectValidation: "./os/ProjectValidationAdmission",
    AgentOsMemory: "./os/MemorySummary",
    WorkspaceBoundary: "./context/WorkspaceBoundary",
    DirectChat: "./dashboard/DirectChat",
    WidgetSource: "./dashboard/WidgetSource",
    WidgetStore: "./dashboard/WidgetStore",
    discussion: "./discussion",
    DiscussionService: "./discussion/DiscussionService",
    EventRedactor: "./events/EventRedactor",
    events: "./events",
    EventTypes: "./events/EventTypes",
    McpCatalog: "./mcp/McpCatalog",
    McpConfigImport: "./mcp/McpConfigImport",
    McpConfigLoader: "./mcp/McpConfigLoader",
    McpConfigValidator: "./mcp/McpConfigValidator",
    McpInteractions: "./mcp/McpInteractions",
    McpOAuth: "./mcp/McpOAuth",
    McpOverrides: "./mcp/McpOverrides",
    McpPrerequisites: "./mcp/McpPrerequisites",
    McpRegistryClient: "./mcp/McpRegistryClient",
    McpServerHost: "./mcp/McpServerHost",
    McpWorkspaceTools: "./mcp/McpWorkspaceTools",
    ArchiveRepository: "./persistence/ArchiveRepository",
    AtomicFile: "./persistence/AtomicFile",
    Retention: "./persistence/Retention",
    RunLock: "./persistence/RunLock",
    SessionResume: "./persistence/SessionResume",
    PathForms: "./policy/PathForms",
    policy: "./policy",
    ScheduleStore: "./schedule/ScheduleStore",
    AuditLog: "./policy/AuditLog",
    PolicyEngine: "./policy/PolicyEngine",
    ProjectClone: "./projects/ProjectClone",
    Layout: "./projects/Layout",
    BareModelRefs: "./providers/BareModelRefs",
    ModelCatalog: "./providers/ModelCatalog",
    CatalogErrorKind: "./providers/CatalogErrorKind",
    ProviderCatalog: "./providers/ProviderCatalog",
    ProviderResolution: "./providers/ProviderResolution",
    MarkdownAgents: "./registry/MarkdownAgents",
    ReviewRunner: "./review/ReviewRunner",
    BestEffort: "./runtime/BestEffort",
    ImageChannel: "./runtime/ImageChannel",
    LogStore: "./runtime/LogStore",
    ProjectOverride: "./runtime/ProjectOverride",
    RunCorrections: "./runtime/RunCorrections",
    RunManager: "./runtime/RunManager",
    RunSnapshots: "./runtime/RunSnapshots",
    SnapshotGitInit: "./runtime/SnapshotGitInit",
    SystemResources: "./runtime/SystemResources",
    UpdateManager: "./update/UpdateManager",
    UpdateSwap: "./update/UpdateSwap",
    SecretStore: "./secrets/SecretStore",
    ChildEnvironment: "./tools/process/ChildEnvironment",
    McpProtocolTools: "./tools/mcp/McpProtocolTools",
    ProcessLedger: "./tools/process/ProcessLedger",
    ProcessManager: "./tools/process/ProcessManager",
    ProcessOutputBus: "./tools/process/ProcessOutputBus",
    SafeGit: "./tools/git/SafeGit",
    SkillCatalog: "./tools/skills/SkillCatalog",
    SkillLibrary: "./tools/skills/SkillLibrary",
    PlanRepository: "./tools/planning/PlanRepository",
    tools: "./tools"
};


for (const [name, file] of Object.entries(MODULES)) {
    Object.defineProperty(module.exports, name, {
        enumerable: true,
        get: () => require(file)
    });
}
