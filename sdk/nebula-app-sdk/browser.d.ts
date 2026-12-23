type BlenderMode = 'background' | 'gui';
type NativeStatus = {connected: boolean; sessionControls?: boolean; studioTools?: boolean; project?: string | null; agentMode?: 'inspect' | 'edit' | 'python'; portable?: {supported: boolean; version: string; installed: boolean; busy: boolean; progress?: {stage: string; completed?: number; total?: number; error?: string} | null}};
type NativeStatusText = {text: string; value?: unknown};

export interface AppContext { sdk: 1 | 2; app: { id: string; name: string; version: string }; permissions: { storage?: boolean; ai?: boolean; network?: string[] }; theme: Record<string, string>; preview?: boolean }
export interface CompletionOptions { prompt: string; system?: string; maxTokens?: number; temperature?: number }
export interface Completion { text: string; model: string; promptTokens?: number|null; outputTokens?: number|null }
export const nebula: {
  ready: Promise<AppContext>;
  native: {
    status(): Promise<NativeStatus>;
    connect(): Promise<NativeStatus & {cancelled?: boolean}>;
    disconnect(): Promise<NativeStatus>;
    capabilities(): Promise<NativeStatusText>;
    sessionStatus(): Promise<NativeStatusText>;
    startSession(mode: BlenderMode): Promise<NativeStatusText>;
    transferSession(mode: BlenderMode): Promise<NativeStatusText>;
    stopSession(): Promise<NativeStatusText>;
    connectProject(): Promise<NativeStatus & {cancelled?: boolean}>;
    connectPortable(): Promise<NativeStatus & {cancelled?: boolean}>;
    connectPortableProject(): Promise<NativeStatus & {cancelled?: boolean}>;
    installPortable(): Promise<NativeStatus>;
    cancelPortable(): Promise<NativeStatus>;
    recoverSession(mode: BlenderMode): Promise<NativeStatusText>;
    setAgentMode(mode: 'inspect' | 'edit' | 'python'): Promise<NativeStatus>;
    checkpoint(): Promise<NativeStatusText>;
    newScene(): Promise<NativeStatusText>;
    openScene(): Promise<NativeStatusText | null>;
    saveCopy(): Promise<NativeStatusText | null>;
    renderPreview(): Promise<NativeStatusText>;
    renderGpu(): Promise<NativeStatusText>;
    jobStatus(jobId: string): Promise<{job: {state: string; workerActive?: boolean; revision: number}; artifacts: Array<{url: string; kind: 'png' | 'glb'}>}>;
    cancelJob(jobId: string): Promise<NativeStatusText>;
  };
  storage: { get<T=unknown>(key: string): Promise<T|null>; set(key: string,value: unknown): Promise<boolean>; delete(key: string): Promise<boolean>; keys(): Promise<string[]> };
  ai: { complete(options: CompletionOptions, options2?: { signal?: AbortSignal }): Promise<Completion> };
  tools: { register(name: string, handler: (args: Record<string,unknown>, context: { signal: AbortSignal })=>unknown|Promise<unknown>): ()=>void };
};
