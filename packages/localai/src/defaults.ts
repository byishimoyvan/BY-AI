/** Shared defaults for the managed local-model runtime. */

/** The loopback address Ollama serves on unless configured otherwise. */
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

/**
 * Ollama's official Windows installer, from ollama.com's stable download link.
 *
 * This is a redirect to the current release rather than a pinned version, so it
 * keeps working as Ollama ships updates. It is used ONLY when the user asks BY
 * AI to install the runtime, is reported with its real size before the user
 * commits, and is deleted after a successful install.
 */
export const OLLAMA_WINDOWS_INSTALLER_URL = 'https://ollama.com/download/OllamaSetup.exe';

/** Ollama's installer is NSIS-based and accepts /S for a silent install. */
export const OLLAMA_SILENT_ARGS = ['/S'];

/** Refuse to start a download larger than this without asking again. */
export const MAX_INSTALLER_BYTES = 4 * 1024 * 1024 * 1024;
