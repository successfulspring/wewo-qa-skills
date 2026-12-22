# Wewo QA Skills

面向测试的 Codex / Claude Code 插件，当前版本 **0.8.0**。

| Skill | 职责 |
| --- | --- |
| `wewo-qa-case-designer` | 理解需求、集中澄清、设计测试点与全量／回归／冒烟用例，评估自动化可行性，维护后续变更。 |
| `wewo-qa-case-executor` | 接收人工 XMind、Excel 或 Designer 正式产物，按需结合 PRD 澄清并分流。测试人员确认后才执行。 |

模型负责业务分析、测试方法、场景与数据、XMind 分支及集合选择；工具负责材料提取、文件导入导出、一致性检查和执行证据。两个阶段都不要求产品源码。目标界面和自动化路线以实际需求、环境及工具能力为准。

## 一份设计，五份交付物

```text
qa-artifacts/<feature>/
|-- requirement-clarifications.xlsx
|-- test-points.xmind
|-- test-cases.full.xlsx
|-- test-cases.regression.xlsx
|-- test-cases.smoke.xlsx
|-- test-execution-report.xlsx       # 执行后产生
`-- .qa-state/
    |-- design.json                 # 唯一设计主数据
    |-- history/                    # 自动保留的旧版本
    `-- runs/                       # 真实执行记录与证据
qa-automation/<artifact-id>/         # 有脚本复用需求时才创建
```

初次先完整读取材料，在对话中讲清角色、主流程、状态变化和关键规则，集中确认后生成初稿；局部疑问随初稿集中答复，再完善用例。范围确认不能代替业务理解确认，已有有效答复直接复用。模型自行组织有业务意义的树，先设计约定范围的全量用例，再按影响和风险选回归，按核心业务可用性选冒烟。三套共享内容和稳定编号，保持冒烟 ⊆ 回归 ⊆ 全量，每条用例附选择依据。

生成时按业务模块推进，未完成的模块和跨模块复查保留在现有复查记录中。日常修改通过 `apply-design --changes` 按编号合并，未提到的用例、断言和分支保持原样，删除需明确理由；合并后仍完整校验并保护人工修改。模型负责业务预期，程序只补可确定的重复字段和引用。初稿、定稿等交付节点统一导出，避免每次局部修改都重写整套产物。

测试人员可填写澄清表答复，或修改用例表允许编辑的内容。AI 先回读、处理冲突并复审，再更新同一设计和全部视图。新的需求或开发材料同样进入这份设计；开发的“已实现／未实现”描述不自动改变业务预期。草稿不能进入执行，已确认的未知结果和已知未完成工作解决后再交接。完整说明见 [Designer](skills/wewo-qa-case-designer/SKILL.md) 和 [Executor](skills/wewo-qa-case-executor/SKILL.md)。

新设计使用 3.9：先完成源材料/原型清单、文档章节清单、操作清单、风险决策和条件台账，再按测试人员的 XMind 习惯组织树和用例。树在叶子前按角色/入口/状态/字段/数据类别/操作/结果路径/下游分支；同一节点下 5 个以上叶子若跨条件或观察面，必须有中间分支，不能把复杂功能压成 `模块 → 功能 → 叶子`。一条用例对应一个准备和一条连续路径；准备、角色、成功与失败/重试、隔离重置或观察时机不同，或跨两个以上操作、超过 5 个叶子时拆用例。每个有全量覆盖的模块至少有一条核心冒烟。每个叶子只验证一个可独立判定的结果，宽泛叶子必须有 atomicity 复核；一个 condition 指向多个叶子时，这些叶子必须共享同一预期结果，否则要拆条件或给出 atomicity 复核。树形/拆例/模块冒烟不合理的，必须有已解决的 structure 复核结论。评审时记录有依据的候选路线，执行前完善比较器和证据要求。准备不足、视觉材料未复核或适用风险未决策不能 final/执行。正常交付复用内置导出回读，不再默认打开 XMind／Excel 做桌面检查。已有 3.0–3.8 仍可使用；旧 1.x／2.x 目录先完整保留，用匹配旧工具回读人工修改，再迁移有效编号、业务预期和真实答复，不能只改版本号。历史执行记录保留在原目录；具体见[数据与迁移规则](skills/wewo-qa-case-designer/references/artifact-contract.md)。

## 同一份 XMind 的画布顺序

Designer 在 `test-points.xmind` 中按全量用例和范围内目标自动分流。Executor 复用同版设计图，本轮范围看执行安排。人工 XMind 则另存为 `test-points.classified.xmind`，源文件保持不变。

1. **执行分流**按可自动化、有条件自动化、人工执行展开。保留业务路径、目标和测试点编号，备注列出判定依据和特殊条件。同一测试点在不同目标下可以有不同结论。
2. **待澄清与说明**仅在有待澄清、待评估或独立说明时出现。先核对 PRD，再请测试人员确认剩余问题。
3. **原始脑图**保留 Designer 的业务树，或人工 XMind 的原始画布。原文件有多张画布时逐张保留。仅有 Excel 时按原始用例整理。

## 已有测试点的分析与执行

1. 人工 XMind 或 Excel 确定本次范围，PRD、原型和已有答复用于补充同版本规则。对冲突和缺失预期集中提问。有问题时才生成单页 `test-point-clarifications.xlsx`。未解决项保留为阻塞。人工输入只在内部整理执行场景，保留原始编号、节点路径、原文和逐项断言，无需重做三份设计用例。
2. 两个 Skill 遵循[同一套评估标准](skills/automation-assessment.md)。Designer 记录有依据的评估，Executor 复用并补齐。可自动化默认分给 Skills，有条件自动化由测试人员选择，人工执行只交接。业务排除项不能转入自动化。
3. 提供上述脑图和 `test-execution-plan.xlsx`。计划只有“执行安排”和“条件准备”两页。相同条件按编号合并。只填写选给 Skills 的特殊条件，账号使用安全引用。人工结果可选填。仅分析时无需登录测试环境。
4. 分析到此停止。测试人员审核后明确确认本次执行范围，再核实条件并运行。填表、上传文件、设计定稿均不授权执行。运行工具核对确认记录、来源版本、安排表和用例目标。未选择或改为人工的项不能启动。人工回填与真实执行证据分别呈现，已提供测试点的统计不代表完整需求覆盖。

详细交接命令见[分析与执行安排](skills/wewo-qa-case-executor/references/assignment.md)。

执行时先核对环境、账号、数据和工具条件。优先复用与当前用例及证据要求匹配的已有脚本。普通 Web 步骤优先用 Playwright 或其他可读取控件和页面值的浏览器工具。稳定的重复步骤可以在本轮批量执行，有持续复用价值时再保存到独立测试工程。只有确需视觉操作或观察的步骤才用 Computer Use，完成后回到原执行路线。全量、回归、冒烟均可直接执行或通过脚本执行。UI 预期保留 UI 观察，接口预期使用真实接口。模拟／单元测试不能替代部署环境验收。主报告只保留“执行结果”和“问题清单”，按业务用例汇总并链接证据。原始断言、准备条件、历史尝试和清理结果保留在内部目录。未执行项折叠显示但仍计入范围。分批执行由 `summarize-task` 汇总到同一份报告。重试和脚本修复保留原始尝试，零执行、缺证据、跳过均不能算整体通过。

交接或迁移时携带整个交付目录及其 `.qa-state/`，保留已有的独立自动化工程。交付语言遵循用户偏好；固定标签支持中英文，原文和业务字面值不翻译。Skill 指令使用英文。

工具测试和文件校验只能证明相应机械行为。覆盖质量需用同版本材料、确认依据及范围与人工用例对照，检查遗漏、错误预期、重复、可执行性和评审成本；用例数量、树深度和工具测试通过率均不能替代这项评估。

## 安装与调用

从本 GitHub 仓库 [successfulspring/wewo-qa-skills](https://github.com/successfulspring/wewo-qa-skills) 安装。市场名和插件名均为 `wewo-qa-skills`。

Codex：添加市场后，在桌面插件界面安装 `wewo-qa-skills`。

```text
codex plugin marketplace add successfulspring/wewo-qa-skills --ref main --sparse .agents/plugins
```

Claude Code：添加市场，再安装插件。

```text
claude plugin marketplace add successfulspring/wewo-qa-skills

claude plugin install wewo-qa-skills@wewo-qa-skills
```

新会话中使用 `$wewo-qa-case-designer` / `$wewo-qa-case-executor`；Claude Code 使用 `/wewo-qa-skills:wewo-qa-case-designer` / `/wewo-qa-skills:wewo-qa-case-executor`。

插件自带 `.mjs` 文件处理工具及已打包的依赖，由 Agent 自动寻找并验证电脑或宿主已有的 Node.js（至少 22.13.0）。测试人员无需安装 Python、运行 npm 或配置依赖，只需提供需求或用例、测试环境及必要的登录授权。公司推广前由维护者确认 Node 版本和宿主能力；缺失或版本不符时交维护者处理，不能假定所有电脑都已具备。Windows 指 Agent 所在的执行环境，与被测项目部署在 Linux 或 Windows 服务器无关。

执行 Skill 会先验证当前 Agent 的浏览器、Computer Use 或接口工具能否实际连接和观察目标，再执行用例。插件安装成功不等于所有 Agent 已具备这些控制能力；公司推广前须按实际使用的宿主版本完成安装及执行验收。缺少能力时明确报告受影响用例，不让测试人员安装运行环境，也不把未执行的用例算作通过。

Git 市场安装仍会取得插件仓库及其历史；上面的稀疏参数只缩小市场目录的获取范围，不会过滤插件源码历史。CI 提供运行 ZIP，只包含 Skill 指令、插件配置、许可说明、JavaScript 工具和必要 PDF 资源，排除维护源码、仓库测试、node_modules 和 Git 状态。ZIP 不会自动替换市场安装。日常从 `main` 更新，不依赖 Tag 或 Release。

源码许可：[MIT](LICENSE)。运行工具依赖声明：[Third-party notices](THIRD_PARTY_NOTICES.md)。

## 维护仓库

`skills/` 是唯一规范源，Designer 与 Executor 各自拥有规范、数据格式和工具源代码；共同说明位于 `skills/runtime-tool.md`。`tooling/` 保存共享运行代码、构建及包校验；`tests/` 保存合成夹具和回归测试；`bin/` 保存实际随插件分发的运行文件。

维护者使用 Node >=22.13.0。仅维护工作需要 npm；安装后的插件不下载依赖。先验证仓库当前分发的文件，再针对源代码或依赖变更重建：

```text
npm ci --ignore-scripts
npm test
npm run validate
claude plugin validate .claude-plugin/plugin.json
claude plugin validate .claude-plugin/marketplace.json --strict
```

源代码、schema、锁定依赖或构建逻辑改变时，校验会明确提示运行包过期；完成源代码回归后运行 `npm run build`，再通过全部校验。运行版本在 `tooling/runtime/core.mjs`，构建记录在 `bin/runtime.json`，包含源码契约以及每个分发文件的哈希和体积。两个宿主插件版本和 package.json 保持一致；只改 Skill 规则、文档或插件版本时可复用运行包，但不能绕过契约检查。维护依赖变更须同步 package-lock.json 及许可声明。

```text
npm run build
npm test
npm run validate
node tooling/package.mjs --output <outside-repository>/wewo-qa-skills.zip
node tooling/package.mjs --smoke <outside-repository>/wewo-qa-skills.zip
```

打包输出必须是仓库外的新文件。归档只包含运行所需文件；打包后的 README 去掉本维护章节。冒烟测试将实际 ZIP 解压到临时目录，用明确的 Node 路径运行，在空工作目录完成导出回读、人工 Excel 接入、真实合成脚本执行、汇总报告及 PDF 提取；不会给安装包复制 node_modules 或运行 npm。维护侧合成夹具仍使用开发依赖，不能把这一检查当作真实公司业务验收。

`tooling/benchmark.mjs design` 使用 `--baseline`、`--candidate`、`--artifacts`、`--output`、`--repeat` 对两版已打包 Node 工具交替回放同一份设计，保存哈希及耗时并检查基线未变。`tooling/benchmark.mjs ui --capture <json> --output <directory>` 复核合成 UI 的真实 before/after 观测；它只测观测判定，不驱动浏览器，也不产生业务验收通过结论。`tooling/quality-benchmark.mjs --root <目录> --output <目录>` 对多份 3.4–3.7 设计统计源清单/操作/条件覆盖、视觉复核、未准备断言，并在有 `human.xmind`/`mapping.csv` 时复用人工映射审计。输入、输出均留在仓库外。不能用导出耗时或合成判定替代模型覆盖质量、Token 成本和实际测试效果评估。

CI 在 Windows 的最低支持版本和当前支持的 Node 24 上验证已提交的运行包，再打包、对解压产物执行冒烟；不会先重建来掩盖仓库中的旧文件。宿主提供校验器时还需分别验证插件和两个 SKILL.md。维护侧校验器自身的环境不是插件运行依赖。普通规则更新无需重建运行工具；CI 不推送仓库、不创建 Tag/Release，也不更新已安装插件。

推广验收需在公司实际 Codex、Claude Code 等宿主和版本中覆盖新安装、升级、澄清及三套用例导出/回读；先用隔离测试页完成实际操作、断言、取证和报告，再用真实内部模块评估业务效果与成本。确认已有或宿主提供的 Node 版本；浏览器控制能力由宿主或维护者集成。缺工具、失败或缺证据时必须明确阻塞。不能让测试人员配置环境；账号登录、系统授权和业务确认保留正常流程。脚本回归不能替代这项验收。

0.5.1 发布时已备份并从 Git 历史移除旧多平台原生程序，保留源码演进记录。历史提交编号因此改变；旧克隆和已有插件市场缓存需要重新获取仓库，普通更新不保证自动回收旧对象。处理旧目录前保留未提交修改、测试产物和授权信息；后续只维护已打包的 Node 工具，不再提交内嵌语言运行时。

运行包依赖及许可由锁定版本和实际打包内容生成，完整许可位于 `bin/THIRD_PARTY_LICENSES.txt`，PDF 字体/CMap 的许可随资源 ZIP 保留。工具不打包 Node 可执行文件或原生 canvas 模块。

安装说明和两个宿主市场清单须指向同一仓库。工具校验只说明机械约束及证据协议成立，业务理解和覆盖仍需测试评审。公司产物、凭据和登录态不提交。仅在用户明确要求上传当前修改时推送。
