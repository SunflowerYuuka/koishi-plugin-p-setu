// Embed the locale so existing NAS deployments can replace just lib/index.js.
const fs = require('node:fs');
const yaml = require('yaml');
const ts = require('typescript');
const locale = yaml.parse(fs.readFileSync('src/locales/zh-CN.yml', 'utf8'));
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
const { options, fileNames, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
const program = ts.createProgram(fileNames, options);
const diagnostics = [...errors, ...ts.getPreEmitDiagnostics(program)];
if (!diagnostics.length) {
  const emitted = program.emit(undefined, (name, text) => {
    if (name.endsWith('.js')) {
      const marker = "require('./locales/zh-CN.yml')";
      if (!text.includes(marker)) throw Error('Missing locale import');
      text = text.replace(marker, () => JSON.stringify(locale));
    }
    ts.sys.writeFile(name, text);
  });
  diagnostics.push(...emitted.diagnostics);
}
if (diagnostics.length) {
  console.error(ts.formatDiagnostics(diagnostics, { ...ts.sys, getCanonicalFileName: s => s }));
  process.exitCode = 1;
}
