# External AI tools

Other AI tools/agents that are installed on this machine or used alongside BY AI.
They are separate from the BY AI runtime and have their own data/privacy terms.

## Freebuff (installed)

- **What**: The free coding agent (AI coding-agent CLI), built on the open-source
  Codebuff platform. No subscription or API key; ad-supported.
- **Install**: `npm install -g freebuff`
- **Version installed**: `freebuff --version` → 0.0.194
- **Usage**: `cd <project>` then run `freebuff`; describe what you want and it
  edits code directly in the project.
- **Models**: country-dependent; GLM / DeepSeek / GPT-x / MiMo / Solar Pro etc.
  Full vs limited mode is determined by region (using a VPN switches to limited).
- **Privacy**: prompts, messages, agent traces, code and repository data are used
  to provide the service and personalize ads; some models may retain submissions
  for AI training. Session limits apply. See freebuff.com / upstream README.
- **Source**: https://github.com/CodebuffAI/freebuff (Apache-2.0)
- **Caveat for BY AI**: Freebuff is NOT part of the BY AI Phase 1-8 runtime and is
  NOT subject to BY AI's risk/approval/audit pipeline. It edits code in whatever
  project you run it in, processed by its platform. Use it only in projects you
  consent to share with an ad-supported remote service.