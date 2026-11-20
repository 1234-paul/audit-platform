#!/usr/bin/env node
/* 为 PyCharm 注册 Node.js SDK（需先关闭 PyCharm，否则会被覆盖） */
const fs = require('fs');
const path = require('path');

const OPTIONS = path.join(process.env.APPDATA, 'JetBrains', 'PyCharm2026.1', 'options');
const JDK = path.join(OPTIONS, 'jdk.table.xml');

const NODE_CANDIDATES = [
  'C:/Program Files/nodejs/node.exe',
  path.join(process.env.USERPROFILE || '', 'nodejs-win-x64', 'node.exe'),
];

const nodePath = NODE_CANDIDATES.find(p => p && fs.existsSync(p));
if (!nodePath) {
  console.error('未找到 node.exe，请先安装 Node.js');
  process.exit(1);
}

if (!fs.existsSync(JDK)) {
  console.error('找不到 jdk.table.xml：' + JDK);
  console.error('请先在 PyCharm 里打开过一次项目');
  process.exit(1);
}

let xml = fs.readFileSync(JDK, 'utf8');

if (xml.includes('<name value="Node.js"')) {
  console.log('Node.js SDK 已存在，无需重复添加');
  process.exit(0);
}

const sdk = [
  '    <jdk version="2">',
  '      <name value="Node.js" />',
  '      <type value="NodeJS" />',
  '      <version value="node-24" />',
  '      <homePath value="' + nodePath.replace(/\\/g, '/') + '" />',
  '      <roots>',
  '        <classPath><root type="composite" /></classPath>',
  '        <sourcePath><root type="composite" /></sourcePath>',
  '      </roots>',
  '      <additional />',
  '    </jdk>',
].join('\n') + '\n';

const marker = '  </component>\n</application>';
if (!xml.includes(marker)) {
  console.error('jdk.table.xml 结构不符合预期');
  process.exit(1);
}

xml = xml.replace(marker, sdk + marker);
fs.writeFileSync(JDK, xml, 'utf8');
console.log('已注册 Node.js SDK -> ' + nodePath);
console.log('现在重启 PyCharm，运行配置应出现在右上角下拉框');