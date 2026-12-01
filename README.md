# Wewo QA Skills

面向测试人员的 Codex / Claude Code 插件，当前版本 **0.5.0**。

| Skill | 职责 |
| --- | --- |
| `wewo-qa-case-designer` | 理解需求、集中澄清、设计测试点与全量／回归／冒烟用例，维护后续变更。 |
| `wewo-qa-case-executor` | 接收人工 Excel 或 Designer 用例，按实际界面选择浏览器或 Computer Use 执行；稳定重复场景按需沉淀脚本，交付真实结果和证据。 |

模型负责业务分析、测试方法、场景与数据、XMind 分支及集合选择；工具负责材料提取、文件导入导出、一致性检查和执行证据。两个阶段都不要求产品源码。目标界面和自动化路线以实际需求、环境及工具能力为准。

公司项目包括 Rivers Promo 外贸商城、ERP、工单、TMS、WMS、卖家管理、财务管理及玖礼 PC／移动端／小程序。**金额／经济规则、Sage、商城终端客户的用例编写和执行交由人工**，包括相关准备与清理；内部非排除行为仍覆盖。具体边界见[公司测试范围](skills/testing-scope.md)。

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

初次先展示业务理解和独立澄清表，复用已有真实整体确认；局部未知结果保留问题，明确部分继续设计。模型自行组织有业务意义的树，先设计约定范围的全量用例，再按影响和风险选回归，按核心业务可用性选冒烟。三套共享内容和稳定编号，保持冒烟 ⊆ 回归 ⊆ 全量，每条用例附选择依据。

测试人员可填写澄清表答复，或修改用例表允许编辑的内容。AI 先回读、处理冲突并复审，再更新同一设计和全部视图。新的需求或开发材料同样进入这份设计；开发的“已实现／未实现”描述不自动改变业务预期。草稿不能进入执行，已确认的未知结果解决后再交接。完整说明见 [Designer](skills/wewo-qa-case-designer/SKILL.md) 和 [Executor](skills/wewo-qa-case-executor/SKILL.md)。

旧 1.x／2.x 目录必须先完整保留，用匹配旧工具回读人工修改，再在新目录迁移到 3.0，保留有效编号、业务预期、真实确认和答复。不能直接改版本号。历史执行记录保留在原目录；具体见[数据与迁移规则](skills/wewo-qa-case-designer/references/artifact-contract.md)。

人工 Excel 可以直接交给执行 Skill：模型读取实际表格并整理执行记录，保留原始编号、单元格原文、步骤和每项预期，不要求用户重做 Designer、XMind 或三份用例表。缺失预期保留为阻塞，排除业务交人工，其他就绪用例继续；报告明确仅覆盖提供的用例。原有 Designer 产物及修改校验继续保留。

执行时先发现环境、账号、数据和工具条件，再由 AI 按实际界面选择 Playwright、Computer Use 或适用接口工具，直接按用例操作并逐项取证，不强制先写脚本。合适的已有脚本直接复用；稳定且需要反复执行的场景再沉淀到独立测试工程。全量、回归、冒烟都支持这两种执行方式。不能绕过失效按钮改走接口后判通过。UI 预期保留 UI 观察，接口预期使用真实接口；模拟／单元测试不能替代部署环境验收。报告覆盖所选用例、全部断言、失败、阻塞、人工范围与清理结果。重试和脚本修复保留原始尝试，零执行、缺证据、跳过均不能算整体通过。

交接或迁移时携带整个交付目录及其 `.qa-state/`，保留已有的独立自动化工程。交付语言遵循用户偏好；固定标签支持中英文，原文和业务字面值不翻译。Skill 指令使用英文。

工具测试和文件校验只能证明相应机械行为。覆盖质量需用同版本材料、确认依据及范围与人工用例对照，检查遗漏、错误预期、重复、可执行性和评审成本；用例数量、树深度和工具测试通过率均不能替代这项评估。

## 安装与调用

从本 GitHub 仓库 [successfulspring/wewo-qa-skills](https://github.com/successfulspring/wewo-qa-skills) 安装。市场名和插件名均为 `wewo-qa-skills`。

Codex：添加市场后，在桌面插件界面安装 `wewo-qa-skills`。

```text
codex plugin marketplace add successfulspring/wewo-qa-skills
```

Claude Code：添加市场，再安装插件。

```text
claude plugin marketplace add successfulspring/wewo-qa-skills

claude plugin install wewo-qa-skills@wewo-qa-skills
```

新会话中使用 `$wewo-qa-case-designer` / `$wewo-qa-case-executor`；Claude Code 使用 `/wewo-qa-skills:wewo-qa-case-designer` / `/wewo-qa-skills:wewo-qa-case-executor`。

Git 市场安装取得完整源码仓库。CI 同时提供按系统裁剪的 ZIP 分发包，只包含 Skill 指令、插件配置、许可说明和当前系统的运行工具，排除维护源码和仓库测试。本地插件加载方式取决于宿主；ZIP 不会自动替换市场安装。

源码许可：[MIT](LICENSE)。运行工具依赖声明：[Third-party notices](THIRD_PARTY_NOTICES.md)。

## 维护仓库

```text
skills/   两个 Skill 的规范、资源和构建输入；共同运行说明只有一份
bin/      各系统运行工具及版本、源码契约和文件哈希记录
tooling/  构建、校验、打包及共享运行源码
tests/    工具回归测试和合成夹具
.github/  构建与分发流程
```

`skills/` 是唯一规范源，安装包从它生成。源码和工具测试供维护者使用，构建临时文件位于系统临时目录。版本变更通过 Git 历史查看。

维护者使用 Python 3.12，安装依赖后验证仓库：

```text
python -m pip install -r tooling/requirements-dev.txt
python -B -m unittest discover -s tests
python -B tooling/validate_package.py
claude plugin validate .claude-plugin/plugin.json
claude plugin validate .claude-plugin/marketplace.json --strict
```

如宿主提供 Skill 校验器，再分别校验两个 `SKILL.md`。根目录 `CLAUDE.md` 是维护上下文，Claude 插件校验可能提示它不作为安装插件的项目上下文加载。

修改运行源码后，在对应系统重建、运行冒烟检查并打包：

```text
python -B tooling/build_runtime.py --output-dir bin/<host-target>
python -B tooling/smoke_runtime.py --runtime bin/<host-target>/wewo-qa
python -B tooling/package_plugin.py --target <host-target> --output <outside-repository>/wewo-qa-skills.zip
```

目标为 `windows-x64`、`linux-x64`、`macos-arm64`、`macos-x64`；Windows 文件名为 `wewo-qa.exe`。普通包校验会列出待重建的目标，不能代替发布检查。四个平台完成构建、原生冒烟和打包后，发布前必须执行：

```text
python -B tooling/validate_package.py --release
```

性能回放工具 `tooling/benchmark_designer.py` 接收 `--baseline`、`--candidate`、`--artifacts`、`--output` 和 `--repeat`。两版工具必须支持同一数据契约。它在仓库外复制固定设计数据，交替运行两版工具，确认业务及用例基线未变，并报告每次和中位耗时；`--native` 在 Windows 上比较打包运行工具。公司输入和结果仅留本地。端到端对话试用另行记录，不能用导出计时替代。

CI 在各平台构建、冒烟和打包，再收集四个平台的产物检查版本、源码契约和文件哈希。CI 上传的运行工具及 ZIP **不会自动写回 Git 仓库或更新已安装插件**；从 Git 市场分发时，维护者仍须确保仓库中的对应运行工具已同步。打包后的 README 保留测试人员说明，去掉本维护章节。

`tooling/requirements-dev.txt` 声明构建依赖范围，并非每个平台的依赖锁定清单。更新依赖或运行工具时，根据实际构建环境和二进制收集内容核对第三方声明，包括传递依赖、可选依赖和本机库；PyInstaller 构建工具与被打入产物的组件应分别说明。

安装说明、插件链接和两个宿主的市场清单应指向本仓库；更新发布配置后运行包校验，确保来源一致。

工具校验通过只说明产物和执行证据符合约束，业务理解及覆盖仍需测试人员确认。第三方声明随运行工具分发；公司产物、凭据和登录态不提交到仓库。仅在用户明确要求上传当前修改时推送远端仓库。
