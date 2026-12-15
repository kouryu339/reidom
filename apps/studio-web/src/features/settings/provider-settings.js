import { t } from "../../shared/i18n.js";

const value = (item, snake, camel) => item?.[snake] ?? item?.[camel];
const modelsOf = (definitions, id) => definitions.models.filter(model => value(model,"provider_uid","providerUid") === id);
const modelName = model => value(model,"model_id","modelId") ?? value(model,"model_name","modelName") ?? model.name;
const endpointOf = provider => value(provider,"base_url","baseUrl") ?? "";
const protocolOf = provider => value(provider,"api_paradigm","apiParadigm") ?? "openai_chat_completions";

export function providerRegistration(definitions, draft) {
  const id = draft.id || Math.max(0,...definitions.providers.map(provider => provider.uid)) + 1;
  const models = definitions.models;
  const newUid = Math.max(1000,...models.map(model => model.uid)) + 1;
  const providers = definitions.providers.map(provider => ({
    id:provider.uid, name:provider.name, base_url:endpointOf(provider), api_key:"",
    type:provider.type ?? value(provider,"builtin_type","builtinType") ?? (protocolOf(provider) === "anthropic_messages" ? "claude" : "openai"),
    api_paradigm:protocolOf(provider), prompt_cache_control:value(provider,"prompt_cache_control","promptCacheControl"),
    enabled_models:modelsOf(definitions,provider.uid).map(model => ({uid:model.uid, model_id:modelName(model),
      max_context_tokens:value(model,"context_window","contextWindow") ?? 128000, reasoning:model.reasoning})),
  }));
  const existing = providers.find(provider => provider.id === id);
  if (existing) Object.assign(existing,{name:draft.name,base_url:draft.endpoint,api_key:draft.key});
  else providers.push({id,name:draft.name,base_url:draft.endpoint,api_key:draft.key,
    type:draft.protocol === "anthropic_messages" ? "claude" : "openai",api_paradigm:draft.protocol,
    enabled_models:[{uid:newUid,model_id:draft.model,max_context_tokens:128000}]});
  return {schema:"agent-runtime-llm-registration/v1",id:"reidom-llm",providers,
    current_model_uid:draft.defaultModel || value(definitions,"current_model_uid","currentModelUid") || existing?.enabled_models[0]?.uid || newUid};
}

export function createProviderSettings({ dialog, invoke, setPending, onSaved }) {
  const form = dialog.querySelector("#settings-provider-form");
  const fields = form.querySelector("fieldset"), status = form.querySelector("[data-provider-status]");
  const retry = form.querySelector("[data-retry-providers]"), save = form.querySelector('[type="submit"]');
  const [provider, name, endpoint, key, model, defaultModel, protocol] =
    ["provider","providerName","endpoint","apiKey","modelId","defaultModel","protocol"].map(id => form.elements.namedItem(id));
  let definitions, request = 0, busy = false, saved = false, baseline;
  const message = (text = "", error = false) => { status.textContent = text; status.toggleAttribute("data-error",error); };
  const selected = () => definitions.providers.find(item => item.uid === Number(provider.value));
  const values = () => ({id:Number(provider.value),name:name.value.trim(),endpoint:endpoint.value.trim(),key:key.value.trim(),
    model:model.value.trim(),protocol:protocol.value,defaultModel:Number(defaultModel.value)});
  function sync() {
    const draft = values();
    const existing = selected();
    key.required = !existing || draft.endpoint !== endpointOf(existing);
    key.placeholder = key.required ? "" : t("keepAiKey");
    save.disabled = !draft.name || !draft.endpoint || (key.required && !draft.key) || (!existing && !draft.model) || JSON.stringify(draft) === baseline;
  }
  function showProvider() {
    const existing = selected();
    const models = modelsOf(definitions,existing?.uid);
    const current = value(definitions,"current_model_uid","currentModelUid");
    name.value = existing?.name || "";
    endpoint.value = endpointOf(existing);
    key.value = model.value = "";
    protocol.value = protocolOf(existing);
    defaultModel.replaceChildren(new Option(t("keepDefaultModel"),""), ...models.map(item => new Option(modelName(item),item.uid)));
    if (models.some(item => item.uid === current)) defaultModel.value = String(current);
    form.querySelector("[data-existing-models]").hidden = !models.length;
    form.querySelector("[data-new-model]").hidden = form.querySelector("[data-new-provider]").hidden = Boolean(existing);
    model.required = !existing;
    baseline = JSON.stringify(values());
    sync();
  }
  async function load(preferred, afterSave = false) {
    const id = ++request;
    fields.hidden = fields.disabled = retry.hidden = true;
    message(t("loadingAiSettings"));
    try {
      const result = await invoke("ai_get_provider_definitions");
      if (!dialog.open || id !== request) return;
      if (!Array.isArray(result?.providers)) throw new Error(t("readAiSettingsFailed"));
      definitions = {...result,models:result.models || []};
      provider.replaceChildren(...definitions.providers.map(item => new Option(item.name,item.uid)),new Option(t("addAiProvider"),"0"));
      const currentModel = definitions.models.find(item => item.uid === value(definitions,"current_model_uid","currentModelUid"));
      const preferredId = preferred || value(currentModel,"provider_uid","providerUid");
      if (definitions.providers.some(item => item.uid === preferredId)) provider.value = String(preferredId);
      showProvider();
      fields.hidden = fields.disabled = false;
      message(afterSave ? t("aiSettingsSaved") : "");
    } catch {
      if (!dialog.open || id !== request) return;
      message(t(afterSave ? "refreshAiSettingsFailed" : "readAiSettingsFailed"),true);
      retry.hidden = false;
    }
  }
  provider.onchange = () => { message(); showProvider(); };
  form.oninput = event => { if (event.target !== provider) { message(); sync(); } };
  retry.onclick = () => void load();
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || save.disabled || !dialog.open) return;
    const draft = values();
    if (!/^https?:\/\//i.test(draft.endpoint)) { message(t("badAiEndpoint"),true); endpoint.focus(); return; }
    busy = true; fields.disabled = true; setPending(true); message(t("saving"));
    try {
      const registration = providerRegistration(definitions,draft);
      const response = await invoke("ai_configure_providers",{input:JSON.stringify(registration)});
      if (!response?.accepted) throw new Error(t("saveAiSettingsFailed"));
      key.value = "";
      saved = true;
      await load(draft.id || registration.providers.at(-1).id,true);
    } catch (error) {
      fields.disabled = false;
      message(error.message || String(error),true);
      sync();
    } finally { busy = false; setPending(false); }
  };
  return { load, reset() { ++request; key.value = ""; if (saved) { saved = false; onSaved(); } } };
}
