# VMObserve 接手与协作

## 作品和教学目标

「怎么分都队」参加操作系统设计赛中西部与华南区域赛功能挑战第 5 题「课程实践案例」。作品选华科虚拟内存实验。学生从一个问题开始，沿着程序动作看 Linux 留下的证据，最后用自己的数据解释一次新结果。区域赛交付依据和已核对的提交格式见[赛题分析](history/PROJ5_COMPETITION_ANALYSIS.md)。

| 学生要学会什么 | 已有实现 | 验收时让学生做什么 |
| --- | --- | --- |
| 3.2 用指针读映射 | 同一进程三次 malloc，六步回放、指针定位、两次 mmap 的边界、按映射求 RSS、重新运行并排比较 | 用自己的 p2、p3 找到各自的原始行。解释为什么两个块能共用一行，算一遍 RSS |
| 3.3 分清申请、首次写入和越界 | 512 MiB 分批触碰六步、原版五次 ps、三种栈条件、实测笔记 | 指出 RSS 首次明显变化在哪一步；分清最后采到的递归层数与内核报告的退出信号 |
| 拓展写时复制与透明大页 | 父子进程八步、改写比例复做；大页四步、两类开关和两种写法 | COW 用父子 PSS 算共享部分；THP 用同次 smaps 的 RSS、AnonHugePages 解释开关两侧差别 |

完整课程目录按指导书列出 7 组 24 项任务，7.4 和 7.5 提供任务说明。实验台的主线是 3.2、3.3 和两项拓展。[课程对照](COURSE_ALIGNMENT.md) · [重点任务](重点任务/README.md)

## 一次点击怎么变成一份证据

| 环节 | 代码入口 | 交接时说明什么 |
| --- | --- | --- |
| 学生选择案例、点步骤或复做 | [目录与课程入口](../work/vmobserve/web/curriculum.js)、[页面事件](../work/vmobserve/web/app.js)、[共用控件](../work/vmobserve/web/ui.js) | 路径、当前记录、案例、步骤和条件；按钮预期出现什么 |
| 按课内动作展示与解释 | [3.2](../work/vmobserve/web/sequence-view.js)、[3.3](../work/vmobserve/web/course-views.js)、[COW 与 THP](../work/vmobserve/web/memory-views.js) | 每个数注明对象和单位，结论能点到本次相应的原文 |
| 接收请求、选择执行环境 | [启动入口](../work/launch.py)、[本地服务](../work/vmobserve/server.py)、[虚拟机复测](../work/openeuler-vm/retest.sh) | 查明执行目标和参数。打开历史记录只读取数据；点复做才创建新任务 |
| 在 Linux 内编译、执行、保留原件 | [统一运行器](../work/vmobserve/runner.py)、[课程探针](../work/proj5-course)、[基础探针](../work/proj5-memory-pilot)、[大页探针](../work/proj5-round2) | 新运行编号、内核、条件、执行状态、原始 JSONL、smaps 或 strace |
| 校验、诊断、导出 | [回放](../work/vmobserve/replay.py)、[诊断](../work/vmobserve/diagnosis.py)、[导出](../work/vmobserve/export.py)、[格式](RESULT_SCHEMA.md) | 区分执行是否完成、证据是否一致、能确认哪条结论。对原因仍有疑问时写出需要的对照 |

同伴拿到仓库后，在根目录执行 `python work/launch.py`，用 Python 3.10+ 即可打开本地网页并读取[随仓实测](../examples)。当前统一实测复验覆盖其中十份参赛记录。在原开发机跑新实验，先执行 `.\work\vm.ps1 status`。若虚拟机未启动，再执行 `.\work\vm.ps1 start` 和 `.\work\vm.ps1 wait`。复用现有磁盘和 SSH 配置，私钥与磁盘留在本机。[运行方法](../work/RUNNER.md)

## 合作方式

- 先读[队员历史贡献](TEAM_README.md)和[开发记录](history/HANDOFF.md)。改动前说明要解决的一个学生操作问题，约好共用文件由谁整合，保留他人未提交的内容。
- 处理采集、校验和导出时，先核对原始样例中有哪些字段。若要增加读数，采样、解析、页面和导出应使用同一含义和单位。
- 修改页面后走一遍真实操作路径。例如，在 3.3 选一页、写笔记、刷新、返回实验、下载并核对页号。自动化检查用独立存储，学生自己的作答单独保存。
- 在[AI 使用说明](AI_USAGE.md)和[验证记录](VERIFICATION.md)写清工具、实际改动和验证结果。需要报告学习效果时，保存试用者的独立回答与所获提示。

## 交付复核

1. 在干净检出上执行 `python -B work/verify_submission.py`，按[统一回归方法](REGRESSION.md)复测。记录提交号、环境和失败的具体步骤。
2. 打开[材料索引](../README.md#参赛材料)，检查技术报告、同类比较、测试、代码来源和人员贡献。现场可按[课堂试用单](FOCUS_TRIAL.md)复核页面。
3. [演示视频和提取码](../README.md#参赛材料)已放在 README。更新交付版时，按[提交检查](COMPETITION_COMMITMENTS.md#提交时核对)核对比赛仓库和希冀重新生成的归档，保留下载回执。
