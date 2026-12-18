# VMObserve · 重点任务可视化实验台

**三次 malloc 申请了三个块，为什么只看到两段映射？** VMObserve 把程序动作、Linux 的原始记录和课内知识放在一起。它是华中科技大学操作系统实验的教学工具，也是 2026 年操作系统设计赛中西部与华南区域赛功能挑战第 5 题「课程实践案例」的参赛项目。

## 打开第一课

在项目根目录运行以下命令，然后打开 <http://127.0.0.1:8765>。Python 3.10 及以上即可回放。Windows 新下载的仓库会直接打开回放模式。项目里已有 openEuler 虚拟磁盘时，页面也提供采集入口。

```sh
python work/launch.py
```

首页的「开始 3.2」会带你进入第一步。页顶的圆圈按程序执行顺序排列，点哪一步，就看哪一步的程序动作、Linux 处理和实测结果。[网页重点任务目录](http://127.0.0.1:8765/labs/focus) · [重点任务说明](docs/重点任务/README.md)

首页还可以直接看两次 openEuler 页表实测。申请 512 MiB 后，页号 1 的 Present 为 0，写完前四分之一时变为 1。另一份记录逐行对照父子进程的物理页帧号。刚 fork 时抽查的 8 页全部共享，子进程每 4 页写 1 页后，页号 0 和 4 分开。两处都能点进采样发生的那一步。[按需调页原文](examples/20261126T124107.942264Z/cases/demand512-1/stdout.jsonl) · [写时复制原文](examples/20261126T123621.058829Z/cases/baseline-16MiB-1/stdout.jsonl)

| 想弄清楚什么 | 从哪里开始 |
| --- | --- |
| 三次 malloc 为什么只看到两段映射？ | [3.2 的 6 步回放](http://127.0.0.1:8765/labs/3.2?replay=sequence)。点第 4 步，看两次 mmap 的地址怎样相接，再打开 smaps 核对驻留量。 |
| 申请 512 MiB 后，哪一步才用上物理内存？ | [3.3 的 6 步回放](http://127.0.0.1:8765/labs/3.3?replay=demand512)与[512 MiB 透明大页实测对照](http://127.0.0.1:8765/labs/3.3?replay=demand512-thp)（支持在匹配的 openEuler 与 WSL2 记录间切换并导出配对 CSV）。接着看[栈增长与溢出](http://127.0.0.1:8765/labs/3.3?replay=stack)，或在[实验笔记](http://127.0.0.1:8765/lesson)里写下自己的预测和解释。 |
| fork 后哪些页仍然共享？只写几个字节为什么会占几十 MiB？ | [拓展实验](http://127.0.0.1:8765/labs/extensions)里有写时复制（8 步）和透明大页（4 步）。 |
| 想记录每步预测与解释，或把两轮实验并排对照？ | 每个回放页底部提供「把本步与另一轮实验并排对照」和「记录本步的预测、观测与解释」，支持搜索、JSON 导出导入与 HTML 报告导出。[学习流程与对照说明](docs/LEARNING_WORKFLOW.md) |
| 想让同学看到同一条记录，或把证据放进报告？ | 点「复制当前步骤链接」，接收方需能访问同一服务和记录。「原始证据」能按编号、参数或状态搜索。「导出实验报告」提供 HTML、CSV、JSON，手机上先展开「目录」。 |

完整课程目录也收入了第 1、2 组 openEuler 实测摘录以及进程、同步和 I/O 案例。[7.2 FIFO](http://127.0.0.1:8765/labs/7.2) 可以复验。7.4 内核模块和 7.5 eBPF 目前只提供课程任务索引。

## 给任课老师的五分钟演示

按上面的命令打开实验台。下面两份记录都随仓附带，演示时可以直接翻看。

1. **先让学生找地址。** 打开[3.2 第四步](http://127.0.0.1:8765/#run=example--20261118T013159.221864Z&topic=sequence&case=0&step=3)，依次点 `p2` 和 `p3`。两个指针各自落在哪个区间？看高亮的映射行，展开「查看实测依据与原文」，点「对照第三次申请前后」，用两次 `mmap` 的返回地址找共同边界。这份记录里，共用映射的驻留量是 12 KiB，堆映射的驻留量是 4 KiB，合计 16 KiB。换一份记录，让学生自己算一次。
2. **再让学生预测一页的变化。** 从首页点「查看写入前后的页表」。先点第②步「申请内存」，看第 1 号页的 Present 位，再问第一次写到它会发生什么。点第③步「写到 ¼」，这个位从 0 变成 1。请学生解释申请 512 MiB 和这一页已经驻留有什么区别。
3. **最后请老师判断。** 学生自己从原文找出共同边界、算出 RSS、解释一页的变化，是否达到了这两项实验的要求？哪一步还需要学生回到终端亲手完成？老师想看学生如何作答时，可以用[试用单和首答复核流程](docs/FOCUS_TRIAL.md)。

## 评委复验内置记录

在干净检出的项目目录运行：

```sh
python -B work/verify_submission.py
```

这条命令核对十份随仓实测。3.2 从原始 `smaps` 重算驻留量。3.3 核对 openEuler 和 WSL2 两套内核上的大页对照。首页的两份 openEuler 页表样例与拓展实验的 WSL2 透明大页页表样例逐项比对原始 JSONL 与回放，核对同一地址的 Present 变化、父子 PFN 分合，以及稀疏写下跨 2 MiB 邻页的连带驻留与 PFN 对齐连续性。每份报告和原文都校验 SHA-256。通过后输出 JSON，失败时指出具体记录并返回非零退出码。[样例和实测读数](docs/FOCUS_BASELINE.md)

下载 3.3 的同屏对照证据后，可离线复核单个文件。在项目根目录运行 `python -B work/verify_submission.py --process-evidence demand-process-evidence.json`。如果原始运行目录放在仓库以外，可以重复使用 `--records` 指向具体运行目录或它们的上一级。改过目录名时，直接指定具体目录即可按原运行编号和报告哈希复核。命令会从原报告重新生成对照，并列出与下载文件不一致的字段。

维护者检查当前工作区，可运行 `python -B tests/run_regression.py`，统一执行 Python、Node、十份随仓实测和可见浏览器回归，并保存日志、截图、下载与校验收据。完整回归需另装测试开发依赖，见[统一回归验收](docs/REGRESSION.md)；仅回放和上述实测复验仍只需 Python。

## 学生 C 编程实战

Windows 安装 Python 3.10+ 并关联 .pyw 后，双击根目录的 [打开C编程实战.pyw](打开C编程实战.pyw)，或从已启动的本地服务进入 [C 编程实战](http://127.0.0.1:8765/lesson#student-design)。点“运行并判题”观察未完成模板的反馈，补全循环后再点一次。保存预测后可自动对比实测。源码和报告保存在本机任务目录和 work/runs。关闭网页后服务仍在本机运行，双击会复用。

**比赛演示建议**　进入 [C 编程实战](http://127.0.0.1:8765/lesson#student-design)，按[任务单](work/lessons/demand/WORKSHEET.md)对照每页写一次和每 4 页写一次。固定 16 MiB，先预测页号 1 是否驻留，再从同一进程的虚拟页、Present、可见的 PFN 及映射 RSS 核对。系统只在各阶段边界抽样，进程次缺页是动作区间内的增量，无法逐条定位到页面。历史记录缺少页表时不补造数据。

仅供个人在本机练习可信代码，禁止用作公共判题服务。只接受单个 course_touch 函数（16 KiB 以内，1–5 轮）。需要支持用户命名空间和挂载隔离的合并 /usr Linux，安装 GCC、Python 3.10+ 和 util-linux。Windows 选用课程 WSL2 或 Ubuntu，可用 VMOBSERVE_WSL_DISTRO 指定。隔离失败即停止，WSL 实测和 openEuler 验收请分开标注。

手动复验时，学生另存模板、编辑 `course_touch`，在 Linux 运行 `python3 -B work/run_all.py --suite course --course-code student --student-source ./student.c --repeats 1`。自动判题通过后采集真实 RSS、次缺页和原文，3.3 课程笔记页可查看结果。步骤、环境配置和跨机收据见[学生任务单](work/lessons/demand/WORKSHEET.md)。收到学习笔记后，使用 `python -B work/verify_submission.py --worksheet vmobserve-learning-notes.json --records "完整运行目录"` 核对报告哈希、案例和引用阶段。

2026-12-02 已完成冻结版本的异机复现验收：A/B 原始采集、自动判题、页面证据引用，以及可见 Edge 原生输入切换记录、保留默认下载保护的笔记导出与真实下载均通过。版本、运行编号、归档哈希与验收边界见[异机复现最终报告](docs/CROSS_MACHINE_REPRODUCTION_20261202.md)。

## 运行自己的实验

Linux 采集需要 GCC；连续分配实验还需要 strace。用 `python3 -B work/run_all.py --suite sequence --check-tools` 可核对当前 Linux 会话的依赖（只报告工具路径和采集环境，不编译、不生成实验记录）。在项目根目录运行：

```sh
python work/doctor.py
python3 work/run_all.py --suite sequence
```

`python work/doctor.py` 可进行只读环境自检（内置样例回放、Linux 依赖、已有虚拟机与 SSH 核查），详见[环境自检说明](docs/ENVIRONMENT_DOCTOR.md)。原开发机上已有 openEuler 虚拟机，可用 `./work/vm.ps1 retest --suite sequence` 或 `./work/vm.ps1 retest --suite demand512-thp --repeats 3 --timeout 120`。每轮实验独立保存环境、源码和原始记录。QEMU 用于观察内存机制。更多实验参数、环境配置与离线导出见[运行说明](work/RUNNER.md)。

## 代码从哪里看

- **采集**：[`work/proj5-course/`](work/proj5-course/)、[基础内存实验](work/proj5-memory-pilot/)、[大页对照](work/proj5-round2/)。
- **解释**：[运行器](work/vmobserve/runner.py)安排实验；[连续分配解析](work/vmobserve/sequence.py)把返回地址与映射对应起来；[诊断规则](work/vmobserve/diagnosis.py)区分已观察到的现象、可能原因和缺少的证据。
- **呈现**：[本地服务](work/vmobserve/server.py)、[网页](work/vmobserve/web/)、[报告导出](work/vmobserve/export.py)。[内置课例](examples/)可独立回放。
- **教学与协作**：[课程对应](docs/COURSE.md) · [学习流程与对照](docs/LEARNING_WORKFLOW.md) · [3.2/3.3 参赛基线](docs/FOCUS_BASELINE.md) · [首次试用单](docs/V071_CLASSROOM.md) · [协作分工](docs/COLLABORATION.md) · [开发交接](docs/HANDOFF.md)。

[对照当期指导书、课程目标和报告要求](docs/COURSE_ALIGNMENT.md) · [回放原版 512 MiB 的五个暂停点](http://127.0.0.1:8765/lesson#original-demand)。

当前本地版本 **0.8.3**。[公开仓库](https://github.com/piaoduoduo/VMObserve) · [参赛承诺](docs/COMPETITION_COMMITMENTS.md) · [往届作品对照](docs/NATIONAL_REFERENCE_STUDY_20261116.md)。

## 参赛材料

- **演示视频（百度网盘）**：待录制，发布后在这里填写分享链接。

以下按区域赛功能挑战第 5 题「课程实践案例」的评审材料要求提供一键直达索引：

| 评审交付项 | 核心入口（点击直达） | 说明 |
| --- | --- | --- |
| **技术与设计文档** | [参赛技术说明](docs/FOCUS_TECHNICAL_REPORT.md) · [系统架构与实现](docs/ARCHITECTURE.md) · [结果数据格式](docs/RESULT_SCHEMA.md) · [采集取消与异常恢复](docs/COLLECTION_LIFECYCLE.md) | 覆盖 3.2/3.3、COW/THP、网页隔离 C 实战、数据口径与进程清理设计 |
| **功能与测试分析** | [实际验证与回归记录](docs/VERIFICATION.md) · [统一回归验收说明](docs/REGRESSION.md) · [3.2/3.3 参赛基线](docs/FOCUS_BASELINE.md) · [异机复现最终报告](docs/CROSS_MACHINE_REPRODUCTION_20261202.md) · [模拟评委复评](docs/COMPETITION_JUDGE.md) | 含十份随仓实测、152 项 Python + 118 项 Node 回归、异机验收及离线复核入口 |
| **教学与课程材料** | [课程目标与指导书对照](docs/COURSE_ALIGNMENT.md) · [学习流程与笔记核验](docs/LEARNING_WORKFLOW.md) · [学生 C 实战任务单](work/lessons/demand/WORKSHEET.md) · [主线实验与试用任务单](docs/FOCUS_TRIAL.md) | 对应华科 OS 实验指导书，提供预测、实测对照、笔记备份与教师首答复核 |
| **同类作品对比** | [往届全国优秀作品对读](docs/NATIONAL_REFERENCE_STUDY_20261116.md) · [区域课程实践作品对照](docs/REGIONAL_COURSE_COMPARISON.md) | 基于固定提交源码与公开资料的客观对照，区分参考方法与原创实现 |
| **问题解决与开发过程** | [阶段开发与交接记录](docs/HANDOFF.md) · [页表观测方案与实测](docs/PAGEMAP_PTE_PLAN.md) · [工作流程复核（2026-11-20）](docs/WORKFLOW_REVIEW_20261120.md) | 保留完整迭代轨迹、失败排障记录与证据边界 |
| **AI 工具使用说明** | [AI 使用记录（持续更新）](docs/AI_USAGE.md) | 如实披露工具、用途、人工设计/审查边界与历次实测范围 |
| **队员贡献与开源合规** | [队员说明与提交对应](docs/TEAM_README.md) · [协作分工](docs/COLLABORATION.md) · [参赛承诺与准则](docs/COMPETITION_COMMITMENTS.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE) · [来源对照](docs/SOURCES.md) | 可通过 `git shortlog -sn main` 核对三名队员原始提交与许可范围 |

## 许可证

© 2026 怎么分都队及 VMObserve 贡献者。

- 队伍原创源代码采用[木兰宽松许可证第 2 版（MulanPSL-2.0）](LICENSE)。
- 队伍原创的实验讲义、技术文档和答辩材料采用[知识共享署名－相同方式共享 4.0 国际许可协议（CC BY-SA 4.0）](https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hans)。

课内示例、教学骨架和引用的第三方材料保留各自的权利归属。复用时可按文件查阅[授权说明](NOTICE)和[课程来源对照](docs/SOURCES.md#课程代码来源)。
