export const PERMISSION_LABELS = {
  'servers.read': 'View servers and status',
  'servers.manage': 'Register, edit and remove servers',
  'service.control': 'Start, stop and restart servers',
  'logs.read': 'View live logs',
  'players.read': 'View player lists and details',
  'players.manage': 'Kick, ban, unban and broadcast',
  'config.read': 'View server configuration',
  'config.write': 'Edit server configuration',
  'files.read': 'Browse and read world files',
  'files.write': 'Upload, edit and delete world files',
  'backups.read': 'View and download backups',
  'backups.manage': 'Create, restore, delete and schedule backups',
  'mods.read': 'View installed mods and search ContentDB',
  'mods.manage': 'Install, update and remove mods',
  'world.manage': 'Import worlds into the world library',
};

export const ROLES = {
  owner: 'Owner',
  admin: 'Administrator',
  operator: 'Operator',
  mod_manager: 'Mod Manager',
  viewer: 'Viewer',
};

const ROLE_PERMISSIONS = {
  owner: ['*'],
  admin: [
    'servers.read','servers.manage','service.control','logs.read','players.read','players.manage',
    'config.read','config.write','files.read','files.write','backups.read','backups.manage',
    'mods.read','mods.manage','world.manage','tunnel.read',
  ],
  operator: ['servers.read','service.control','logs.read','players.read','players.manage','backups.read'],
  mod_manager: ['servers.read','logs.read','mods.read','mods.manage'],
  viewer: ['servers.read','logs.read','players.read','config.read','files.read','backups.read','mods.read'],
};

const IMPLIED_PERMISSIONS = {
  'servers.manage': ['servers.read'],
  'service.control': ['servers.read'],
  'players.manage': ['players.read'],
  'config.write': ['config.read'],
  'files.write': ['files.read'],
  'backups.manage': ['backups.read'],
  'mods.manage': ['mods.read'],
  'world.manage': ['servers.read'],
};

export function permissionsForAccount(account) {
  if (!account || account.active === false) return [];
  if (account.role === 'owner') return ['*'];
  const permissions = new Set([...(ROLE_PERMISSIONS[account.role] || []), ...(Array.isArray(account.permissions) ? account.permissions : [])]);
  for (const [grant, implied] of Object.entries(IMPLIED_PERMISSIONS)) {
    if (permissions.has(grant)) for (const permission of implied) permissions.add(permission);
  }
  return [...permissions];
}

export function hasPermission(account, permission) {
  const permissions = permissionsForAccount(account);
  return permissions.includes('*') || permissions.includes(permission);
}

function requiredPermission(method, pathname) {
  if (pathname === '/api/session' || pathname === '/api/login' || pathname === '/api/logout' || pathname === '/api/password' ||
      pathname.startsWith('/api/2fa/')) return null;
  if (pathname === '/api/users' || pathname.startsWith('/api/users/')) return 'users.manage';
  if (pathname === '/api/update' || pathname === '/api/games' || pathname.startsWith('/api/games/')) return 'update.manage';
  if (pathname === '/api/tunnel/status' || pathname === '/api/playit/status' || pathname === '/api/networking') return method === 'GET' ? 'tunnel.read' : 'tunnel.manage';
  if (pathname.startsWith('/api/tunnel/')) return 'tunnel.manage';
  if (pathname === '/api/tunnel') return method === 'GET' ? 'tunnel.read' : 'tunnel.manage';
  if (pathname === '/api/setup/discover') return 'servers.manage';
  if (pathname === '/api/servers') return method === 'GET' ? 'servers.read' : 'servers.manage';

  const match = pathname.match(/^\/api\/servers\/([^/]+)(?:\/(.*))?$/);
  if (!match) return null;
  const tail = match[2] || '';
  if (!tail || tail === 'status') return method === 'GET' ? 'servers.read' : 'servers.manage';
  if (tail === 'settings') return 'servers.manage';
  if (tail === 'action') return 'service.control';
  if (tail === 'logs' || tail === 'logs/stream') return 'logs.read';
  if (tail === 'players') return method === 'GET' ? 'players.read' : 'players.manage';
  if (tail.startsWith('players/') || tail === 'unban' || tail === 'say') return 'players.manage';
  if (tail === 'config') return method === 'GET' ? 'config.read' : 'config.write';
  if (tail === 'network') return method === 'GET' ? 'servers.read' : 'tunnel.manage';
  if (tail === 'files' || tail.startsWith('files/')) {
    if (method === 'GET') return 'files.read';
    return 'files.write';
  }
  if (tail === 'backups' || tail.startsWith('backups/')) {
    if (method === 'GET') return 'backups.read';
    return 'backups.manage';
  }
  if (tail === 'mods' || tail === 'contentdb/search' || tail === 'dashboard-bridge') return method === 'GET' ? 'mods.read' : 'mods.manage';
  if (tail.startsWith('contentdb/') || tail.startsWith('mods/')) return 'mods.manage';
  if (tail === 'world-import') return 'world.manage';
  return null;
}

export function authorizeRequest(account, method, pathname) {
  const permission = requiredPermission(method, pathname);
  if (!permission) return { allowed: false, reason: 'This API endpoint is not available to dashboard accounts.' };
  if (['users.manage','tunnel.manage','update.manage'].includes(permission) && account.role !== 'owner') return { allowed: false, reason: 'Only the Owner can perform this action.' };
  if (!hasPermission(account, permission)) return { allowed: false, reason: 'Your account permissions do not allow this action.' };

  const serverMatch = pathname.match(/^\/api\/servers\/([^/]+)/);
  if (serverMatch && account.role !== 'owner' && account.serverIds?.[0] !== '*' &&
      !account.serverIds?.includes(serverMatch[1])) {
    return { allowed: false, reason: 'You do not have access to this Luanti server.' };
  }
  return { allowed: true };
}
