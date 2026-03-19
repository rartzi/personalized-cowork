# Short-Term Memory — Current Session

## Current Task: Auto-TTS (hardcoded, not prompt-based)

### Plan
1. **Make `speak` public** on LocalMcpServer (change `private` to `public`)
2. **Remove the `speak` tool** from `listTools()` — no longer exposed to LLM
3. **Remove the voice mode prompt block** from `index.ts` — no more `<voice_mode>` instructions
4. **Add auto-TTS** at `finishReason === 'stop'` in `index.ts`:
   - If voice mode ON, use a quick LLM call to summarize `assistantMessage` into 2-3 spoken sentences
   - Then call `localMcpServer.speak()` with the summary
   - Do this AFTER `onDone()` so the UI shows the response immediately, speech follows
5. **Remove the `speak` tool call handler** from `callTool()` case switch (keep speak method for programmatic use)

### Key Files
- `src/main/index.ts` — agentic loop, voice mode prompt, onDone handler
- `src/main/tools/local-mcp-server.ts` — speak tool definition, speak method

### Previous Work
- v0.1.0 released, built locally
- GitHub Actions disabled by AZ enterprise admin
