import { createRoot } from 'react-dom/client';
import { createApp } from './core/app';
import { loadPlugins } from './core/plugins';
import { guidePanel } from './panels/controls/Guide';
import { drivePanel } from './panels/drive';
import { inspectorPanel } from './panels/inspector';
import { createEventLog } from './panels/log';
import { overviewColumns, overviewPanel } from './panels/overview';
import { createMap, goTo } from './map';
import { builtinActions } from './shell/wheel/actions';
import { Shell } from './shell/Shell';
import { videoPanel } from './video';
import './theme.css';
import './shell/shell.css';

const app = createApp(createMap, videoPanel);
const { api } = app;
for (const c of overviewColumns) api.defineColumn(c);
for (const p of [overviewPanel(app), inspectorPanel(app), drivePanel(app), guidePanel(app)]) api.definePanel(p);
for (const a of builtinActions({ confirmPilot: app.confirmPilot, goTo, showDetails: (id) => app.details.set(id), pickView: app.pickView })) api.defineAction(a);

createRoot(document.getElementById('root')!).render(<Shell app={app} log={createEventLog(api)} />);
loadPlugins(api);
