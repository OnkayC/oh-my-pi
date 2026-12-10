# Hindsight Agent Bridge: Claude Code and Antigravity CLI

Use a bridge build that supports these hosts. Both use the existing bridge configuration at `~/.hindsight/agent-bridge.json`. The hooks send conversation text to the Hindsight server in that configuration. Enable them only in projects whose conversations you want to retain.

## Claude Code

1. Register the MCP server. Choose a different name if `hindsight` is already in use.

   ```sh
   claude mcp add --scope user --env HINDSIGHT_HARNESS=claude hindsight -- hindsight-agent-bridge mcp
   ```

2. Merge these entries into `hooks` in `.claude/settings.local.json` for one project or `~/.claude/settings.json` for all projects. Preserve existing hook entries.

   ```json
   {
     "hooks": {
       "SessionStart": [{"hooks": [{"type": "command", "command": "hindsight-agent-bridge hook claude session-start", "timeout": 30}]}],
       "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "hindsight-agent-bridge hook claude user-prompt-submit", "timeout": 30}]}],
       "Stop": [{"hooks": [{"type": "command", "command": "hindsight-agent-bridge hook claude stop", "timeout": 60}]}],
       "SessionEnd": [{"hooks": [{"type": "command", "command": "hindsight-agent-bridge hook claude session-end", "timeout": 60}]}]
     }
   }
   ```

3. Start a new Claude Code session and check the `hindsight` server in `/mcp`.

## Antigravity CLI

1. Register the MCP server. Choose a different name if `hindsight` is already in use.

   ```sh
   agy mcp add --env HINDSIGHT_HARNESS=antigravity hindsight -- hindsight-agent-bridge mcp
   ```

2. Add this entry to `.agents/hooks.json` for one project or `~/.gemini/config/hooks.json` for all projects. Preserve other entries.

   ```json
   {
     "hindsight": {
       "SessionStart": [{"type": "command", "command": "hindsight-agent-bridge hook antigravity session-start", "timeout": 30}],
       "PreInvocation": [{"type": "command", "command": "hindsight-agent-bridge hook antigravity user-prompt-submit", "timeout": 30}],
       "Stop": [{"type": "command", "command": "hindsight-agent-bridge hook antigravity stop", "timeout": 60}]
     }
   }
   ```

3. Start a new `agy` session. Check the hooks in `/hooks` and the MCP server in `/mcp`.

Antigravity CLI retains completed turns at `Stop`. The hooks ignore the Antigravity App and IDE, even if they load the same hook configuration. In either CLI, pass the exact `scope` from the latest `<hindsight_bridge>` message to `recall`, `reflect`, and `retain`.
