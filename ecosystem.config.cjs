module.exports = {
  apps: [
    {
      name: 'homesecu-viewer',
      cwd: __dirname,
      script: 'backend/server.js',
      node_args: '--env-file=.env',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '250M',
      restart_delay: 2000,
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
