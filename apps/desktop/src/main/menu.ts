import { Menu, MenuItemConstructorOptions, shell } from 'electron';
import { PROJECT_ROOT } from './env';

export interface MenuActions {
  onDoctor: () => void;
}

/**
 * Application menu. Deliberately small: the interesting surface lives in the
 * window, and every item routes to the same runtime the CLI uses.
 */
export function buildMenu(actions: MenuActions): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'BY AI',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'quit', label: 'Exit BY AI' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Run doctor', click: () => actions.onDoctor() },
        { type: 'separator' },
        {
          label: 'Open project folder',
          click: () => {
            void shell.openPath(PROJECT_ROOT);
          },
        },
        {
          label: 'About BY AI',
          click: () => {
            void shell.openExternal('https://github.com/by-ai-lab');
          },
        },
      ],
    },
  ];

  return Menu.buildFromTemplate(template);
}
