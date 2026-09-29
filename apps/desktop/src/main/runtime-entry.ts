/**
 * The runtime is bundled into its own file so the Electron main process can
 * load it lazily.
 *
 * Two reasons, both load-bearing:
 *  - The window paints immediately instead of waiting for the whole BY AI
 *    runtime graph to initialise.
 *  - If the runtime fails to load (a broken build, a missing native module),
 *    the failure happens inside a `require` the app controls, so it can be
 *    reported on screen and written to desktop.log instead of crashing the
 *    main process with an unattributable "A JavaScript error occurred".
 */
export { BYAIRuntime } from '@by-ai-lab/runtime';
