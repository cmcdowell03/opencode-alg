/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createMemo, Show } from "solid-js"
import { activityLine } from "./activity.ts"

export default Plugin.define({
  id: "opencode-alg-v2-preview",
  setup(ctx) {
    return ctx.ui.slot({
      append: "session.composer.top",
      render(input) {
        const line = createMemo(() => activityLine(ctx.data.session, input.sessionID))
        return (
          <Show when={line()}>
            {text => <text fg={ctx.theme.text.muted} height={1} wrapMode="none" truncate>{text()}</text>}
          </Show>
        )
      },
    })
  },
})
