import { TauriConversationTransport } from "../../../vendor/orbit-runtime/conversation-svelte/orbit-conversation-svelte.js";

import { locale, t } from "../../shared/i18n.js";
const PERSISTENCE_CONTRACT = "agent-conversation-persistence/v1";
const withDates = (archive) => ({
  ...archive,
  createdAt: typeof archive.createdAt === "number" ? new Date(archive.createdAt).toISOString() : archive.createdAt,
  updatedAt: typeof archive.updatedAt === "number" ? new Date(archive.updatedAt).toISOString() : archive.updatedAt,
});

export function configureAssistant({ conversation, invoke, listen, getProjectId, drawDraft, prepareMusic = content => content, onStateChange, onError }) {
  let timer;
  let saving = null;
  let savedVersion = "";
  const projects = new Map();
  const version = () => `${conversation.state.conversationId}:${conversation.state.revision}:${conversation.state.records.length}:${conversation.state.modelUid}`;
  const bound = id => projects.get(id) === getProjectId();
  const history = (action, args = {}, projectId = getProjectId()) => invoke("ai_conversation_history", { projectId, action, ...args });
  const prepare = async projectId => {
    const result = await invoke("ai_prepare_conversation", { projectId });
    if (result.conversation_id) projects.set(result.conversation_id, projectId);
    return result;
  };
  const save = async () => {
    clearTimeout(timer);
    const state = conversation.state;
    if (!bound(state.conversationId) || !state.snapshotReceived || state.runtimeState !== "waiting" || !state.records.length) return;
    if (saving) await saving;
    if (!bound(state.conversationId) || state.conversationId !== conversation.state.conversationId || conversation.state.runtimeState !== "waiting") return;
    const currentVersion = version();
    if (savedVersion === currentVersion) return;
    saving = conversation.saveConversation().then(archive => {
      if (archive) savedVersion = currentVersion;
      return archive;
    });
    try { return await saving; } finally { saving = null; }
  };

  async function switchConversation(action, args = {}) {
    const projectId = getProjectId();
    clearTimeout(timer);
    if (saving) await saving;
    if (projectId !== getProjectId()) throw new Error("作品已切换，请重试");
    const binding = await history(action, args, projectId);
    if (binding.runtimeConversationId) projects.set(binding.runtimeConversationId, projectId);
    return binding;
  }
  const controller = {
    contract: PERSISTENCE_CONTRACT,
    async list(query = {}) {
      const projectId = getProjectId();
      const page = await history("list");
      if (projectId !== getProjectId()) throw new Error("作品已切换，请重新打开会话历史");
      const search = query.search?.toLowerCase();
      return { items: page.items.map(withDates).filter((item) => !search || `${item.title} ${item.preview}`.toLowerCase().includes(search)) };
    },
    create: () => switchConversation("create"),
    restore: ({ archiveId }) => switchConversation("restore", { archiveId }),
    async save({ runtimeConversationId, title }) {
      if (!bound(runtimeConversationId)) throw new Error("会话不属于当前作品");
      // The host owns the archive binding; do not send the ID of a previously open session.
      return withDates(await history("save", { conversationId: runtimeConversationId, title }));
    },
  };
  const providerController = {
    getProviderDefinitions: () => invoke("ai_get_provider_definitions"),
    configureProviders: ({ input }) => invoke("ai_configure_providers", { input }),
    setConversationModel: ({ conversationId, modelUid }) => invoke("ai_set_conversation_model", { conversationId, modelUid }),
  };
  const transport = new TauriConversationTransport({
    id: "reidom-tauri", listen,
    invoke: (command, payload) => command === "ai_prepare_conversation"
      ? prepare(payload?.projectId ?? getProjectId()) : invoke(command, payload),
    prepareArgs: () => ({ projectId: getProjectId() }),
    snapshotArgs: (conversationId) => ({ args: { conversationId } }),
    sendArgs: ({ conversationId, content, clientMessageId }) => ({ args: {
      conversationId, content: prepareMusic(content, clientMessageId, projects.get(conversationId)), clientMessageId,
    } }),
    commandArgs: (conversationId) => ({ args: { conversationId } }),
    permissionArgs: ({ conversationId, toolCallId, decision }) => ({ args: { conversationId, toolCallId, decision } }),
    // Deliberately omit imageImport: both upload and clipboard images are disabled.
  });
  // The current desktop host supplies pause, not a separate resume command.
  transport.resume = undefined;
  conversation.addEventListener("agent-conversation-ready", () => {
    clearTimeout(timer);
    savedVersion = "";
  });
  conversation.addEventListener("agent-conversation-state-change", () => {
    onStateChange();
    clearTimeout(timer);
    if (conversation.state.runtimeState === "waiting") timer = setTimeout(() => save().catch((error) => onError(`会话历史保存失败：${String(error)}`)), 1200);
  });
  conversation.addEventListener("agent-conversation-error", ({ detail }) => onError(detail?.message || "会话连接失败"));
  conversation.mount({
    transport, locale:locale(), theme:"green", colorScheme:"light", density:"compact",
    persistence:{ enabled:true, showHistory:true, controller },
    // In the official Svelte dock this gate exposes the provider editor,
    // not a composer file/image input (which is deliberately unconfigured).
    providerControls:{ enabled:true, showModelSwitcher:true, showImport:true, controller:providerController },
    composerActions:[{ id:"reidom-music-draft", label:t("draft"), run:() => drawDraft(conversation.trigger()) }],
  }, drawDraft);
  return { save, async openProject() {
    const projectId = getProjectId();
    const { conversation_id: id } = await prepare(projectId);
    if (projectId !== getProjectId() || !id) return;
    if (conversation.conversationId !== id || conversation.state.connection !== "connected" || !conversation.state.snapshotReceived)
      await conversation.openConversation(id);
  } };
}
