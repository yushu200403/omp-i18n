import * as path from "node:path";
import { formatDictionaryIssue, readDictionaries } from "./dictionary-validation";

const directory = path.resolve(process.argv[2] ?? path.join(import.meta.dir, "..", "dicts", "zh-CN"));
const report = readDictionaries(directory);
for (const issue of report.errors) console.error(`错误：${formatDictionaryIssue(issue)}`);
for (const issue of report.warnings) console.warn(`提示：${formatDictionaryIssue(issue)}`);
console.log(`词典质量：${report.files} 个文件，${report.entries.size} 个精确键，保留 ${report.identities} 条恒等映射，${report.errors.length} 个错误，${report.warnings.length} 个大小写提示。`);
process.exitCode = report.errors.length ? 1 : 0;
