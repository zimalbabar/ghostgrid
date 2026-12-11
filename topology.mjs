export const services = [
  { id: 'gateway', name: 'API Gateway', description: 'Public entry point', dependencies: [] },
  { id: 'auth', name: 'Authentication', description: 'Identity and sessions', dependencies: ['database'] },
  { id: 'database', name: 'Database', description: 'Application data', dependencies: [] },
  { id: 'portal', name: 'Learning Portal', description: 'Course access and sign-in', dependencies: ['gateway', 'auth'] },
  { id: 'notifications', name: 'Notifications', description: 'Email and reminders', dependencies: [] },
];
