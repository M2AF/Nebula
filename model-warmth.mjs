// Retention never changes placement or unloads models owned by other applications.
export function retainPreviousChatModel(previous,next,settings) {
 if(!settings.keepModelsWarm||previous.inferenceBackend!=='ollama'||next.inferenceBackend!=='ollama'||previous.cpuOnly||next.cpuOnly||previous.qualityMode||next.qualityMode)return false;
 const host=route=>String(route.host||route.ollamaUrl||'http://127.0.0.1:11434').replace(/\/+$/,'');
 const configured=new Set([settings.model,settings.fastModel]);
 return host(previous)===host(next)&&configured.has(previous.model)&&configured.has(next.model);
}
