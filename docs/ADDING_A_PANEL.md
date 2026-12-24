# Adding a panel

A drop-in is one ES module in `plugins/ui/`. No rebuild. The station lists it in `/plugins.json`
(an array of same-origin URLs) and the UI loads each one at start. Example: `plugins/ui/speed.js`.

```js
export default (api) => {
  api.definePanel({
    id: 'hello', title: 'Hello', slot: 'right', scope: 'robot',
    mount(el) {
      el.textContent = api.tabs.active.get();
      return () => {};               // cleanup: unsubscribe everything you subscribed
    },
  });
};
```

| Field | Values |
|---|---|
| `slot` | `center` (map and video, full screen), `right` (floating card: the robot list on `overview` scope, otherwise the Details card), `bottom` (card, bottom right), `overlay` (floats over the map) |
| `scope` | `overview`, `robot`, `both` |
| `order` | lower comes first, default 100 |
| `requires` | features the robot must have: `drive`, `nav`, `slam`, `video` |

- `robot` panels are remounted when the tab changes; `api.tabs.active.get()` is that robot.
- Stores (`api.robots`, `api.tabs.active`, ...) have `get()` and `subscribe(fn)`. Update text at most 10 times a second.
- `api.call(id, rpc, params)` never rejects: check `ok` and `error`.
- `api.subscribe(suffix, id, fn)` returns an unsubscribe function.
- Data from the network is untrusted: check its shape, use `textContent`, never `innerHTML`.
- Also available: `defineMapLayer`, `defineCommand` (Ctrl+K), `defineColumn` (overview table), `defineStatus` (tab indicator, lowest `order` wins), `defineAction` (command wheel choice; `icon` is an icon name or SVG path data, `when` returns `true`, `false` to hide, or a reason to show it disabled).
- A command appears in Controls settings by itself. Its `keys` (`"G"`, `"Ctrl+Shift+G"`, or a `KeyboardEvent.code`) is the default binding.
- Ids must be unique. A plugin that fails to load shows a toast; a panel that throws in `mount` shows an error in its own box.

The full contract is `ui/src/api.ts`.
