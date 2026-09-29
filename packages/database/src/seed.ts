import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding database...');

  const userCount = await prisma.user.count();
  if (userCount > 0) {
    console.log('Users already exist. Skipping user seed.');
    return;
  }

  const passwordHash = await bcrypt.hash('byailab-dev-password', 10);
  const user = await prisma.user.create({
    data: {
      email: 'dev@by-ai-lab.local',
      name: 'BY AI Lab Developer',
      passwordHash,
    },
  });
  console.log('Created development user:', user.email);

  await prisma.setting.createMany({
    data: [
      { key: 'demo_mode', value: true, type: 'boolean' },
      { key: 'max_agent_iterations', value: 8, type: 'number' },
      { key: 'terminal_timeout_ms', value: 30000, type: 'number' },
      { key: 'terminal_output_limit_kb', value: 100, type: 'number' },
      { key: 'require_approval_for_modifications', value: true, type: 'boolean' },
      { key: 'require_approval_for_terminal', value: true, type: 'boolean' },
      { key: 'network_tools_enabled', value: false, type: 'boolean' },
    ],
  });
  console.log('Seeded settings.');

  const exampleProject = await prisma.project.create({
    data: {
      name: 'example-node-api',
      description: 'Seeded example Node.js API project',
      path: 'projects/example-node-api',
      language: 'javascript',
      framework: 'node',
      ownerId: user.id,
    },
  });

  await prisma.projectFile.create({
    data: {
      projectId: exampleProject.id,
      path: 'server.js',
      content:
        "const http = require('http');\nconst server = http.createServer((req, res) => {\n  res.writeHead(200, { 'Content-Type': 'text/plain' });\n  res.end('Hello from example-node-api\\n');\n});\nserver.listen(3001, () => console.log('listening on 3001'));\n",
      language: 'javascript',
    },
  });
  console.log('Seeded example project.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });