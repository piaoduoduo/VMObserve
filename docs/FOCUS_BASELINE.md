# 3.2 与 3.3 的参赛基线

两项原课例使用同一份 openEuler 记录 `examples/20261118T013159.221864Z`，报告 SHA-256 为 `7471631ce89130bfcf0caef4bacb0ef6de291ce11405d17279d76ac922c880a8`。复现入口为 `python3 work/run_all.py --suite group3 --repeats 1 --timeout 120`，重新执行会生成新的地址和记录编号。指导书对应关系见 [课程依据](COURSE_ALIGNMENT.md)。

| 指导书任务 | 案例 | 关键观测 |
| --- | --- | --- |
| 3.2，PDF 第 10–11 页 | `sequence-1` | 第三次申请后，1281 KiB 申请量对应 1428 KiB 相关映射，其中 RSS 为 4 + 12 = 16 KiB。 |
| 3.3，PDF 第 11–12 页 | `demand512-1` | 申请后目标映射 RSS 为 8 KiB。写入四分之一时，累计写入 32768 个位置，匿名大页用量为 128 MiB，本步进程次缺页增加了 266 次。 |

2026-11-20 新增的 512 MiB 受控采集在 Ubuntu 24.04.5 LTS 的 WSL2 执行。[内置记录](../examples/20261120T113225.827429Z/report.json)为 `20261120T113225.827429Z`，报告 SHA-256 为 `9d7aa036cd908c7bbd110dc8f4755a594486e0a07d4073a2be3d43bcd5f9110e`，详见 [采集说明](../work/RUNNER.md#33-的-512-mib-透明大页对照)。三轮均在写到四分之一时记录到同样结果，两组映射 RSS 同为 128 MiB。禁用组的匿名大页用量为 0 KiB，次缺页为 32768 次，请求组用了 128 MiB 匿名大页，次缺页为 64 次。

## 演示视频与记录

[演示视频](../README.md#参赛材料)先回放内置实测，再在网页上运行两次 C 程序，最后回到 3.3 导出笔记。复查时按下面的时间找对应步骤。

| 视频位置 | 画面和讲解 | 对应记录 |
| --- | --- | --- |
| 01:45、01:58、02:11 | 在 p2、p3 之间切换，亮起的块变了，映射行没变。堆和匿名映射的 RSS 合计为 4 + 12 = 16 KiB | [11 月 18 日，3.2 第 4 步](../examples/20261118T013159.221864Z/report.json) |
| 04:32、12:00 | 写完前四分之一时，循环还没写到页号 32768，Present 已从 0 变为 1。写到一半时，循环才写到这一页 | [11 月 26 日，3.3 页表样例](../examples/20261126T124107.942264Z/cases/demand512-1/stdout.jsonl) |
| 06:25、07:29 | 每 4 KiB 写 1 字节，写到 128 MiB 时，禁用和请求大页两组的次缺页分别增加 32768 次和 64 次。另在 32 MiB 内每隔 2 MiB 写 1 字节，两组 RSS 分别为 64 KiB 和 32 MiB | [按 4 KiB 步长复核](../examples/20261120T120355.446473Z/report.json)和[稀疏写入实测](../examples/20261203T120213.644315Z/report.json) |
| 08:34、08:43 | 刚 fork 时 8 个抽样页都共享，子进程每 4 页改写 1 页后，页号 0 和 4 的父子页帧号分开 | [11 月 26 日，COW 页表样例](../examples/20261126T123621.058829Z/report.json) |
| 10:48 | 同样申请 16 MiB，改成每 4 页写一次，写入位置从 4096 个降到 1024 个，RSS 从 16 MiB 降到 4 MiB | 12 月 27 日在 WSL2 运行的两次判题，编号为 `20261227T091804.866161Z`、`20261227T091909.158816Z`。仓库另附 [12 月 18 日的同条件对照](evidence/stride-20261218.json) |

**为什么 3.3 的次缺页次数不同？** 视频 04:32 使用 11 月 26 日的页表样例，写完前四分之一时，目标映射的 RSS 为 131420 KiB，本步进程次缺页增加了 149 次。本页开头原课例的 266 次来自 11 月 18 日的另一轮运行。[12 月 12 日的跨环境复验](evidence/vm-reproduction-20261212.json)则用来比较 openEuler 和 WSL2 上同一页号的驻留时机。

## 首页的两份页表实测

两份样例都在 openEuler 24.03 LTS 虚拟机中采集。3.3 的程序刚拿到指针时，8 个抽样页中只有页号 0 已驻留。页号 1 在写入前后的虚拟地址相同，Present 从 0 变为 1。[3.3 逐页原文](../examples/20261126T124107.942264Z/cases/demand512-1/stdout.jsonl)

在另一份实测中，父进程先写满 16 MiB 后 fork。抽查的 8 页起初逐页共享。子进程每 4 页写 1 页后，页号 0、4 的父子 PFN 分开，其余 6 页仍共享。首页列出改写后的 8 对 PFN，点击可逐步回看。[COW 父子采样原文](../examples/20261126T123621.058829Z/cases/baseline-16MiB-1/stdout.jsonl)

## 透明大页（THP）逐页页表实测

2026-12-03 在 WSL2（Ubuntu 24.04.4 LTS，内核 `6.6.87.2-microsoft-standard-WSL2`，`CAP_SYS_ADMIN`，全局 THP `always [madvise] never`）补采了含 `/proc/pid/pagemap` 的 32 MiB 透明大页双模式对照 [20261203T120213.644315Z](../examples/20261203T120213.644315Z/report.json)（报告 SHA-256 为 `d085266e78735cad82cfc394ab7710e9a66c12d8fedb8b4f0a7d16592c3222c6`）。原有 openEuler 样例 `20261119T162831.720565Z` 保持不变。

- 稀疏写入时，程序在 32 MiB 内每隔 2 MiB 写 1 字节，共写 16 字节。禁用组的 RSS 为 64 KiB（`AnonHugePages=0`），跨 2 MiB 边界抽查的 6 页中，只有直接写过的 `#0`、`#512` 显示 `Present=1`。请求组的 RSS 为 32 MiB（`AnonHugePages=32 MiB`），没写过的 `#1`、`#256`、`#511`、`#513` 也都显示 `Present=1`。两个区间的抽样 PFN（`0x127a00..0x127bff` 与 `0x12ec00..0x12ec01`）符合 2 MiB 对齐和各自区间内连续分配的特征。[稀疏写请求大页原文](../examples/20261203T120213.644315Z/cases/thp-sparse-on-1/stdout.jsonl)
- 逐页写完 8192 个基础页后，两组 RSS 都是 32 MiB。禁用组的次缺页为 8192 次，抽样 PFN 分散。请求组的次缺页为 16 次，`AnonHugePages=32 MiB`，抽样 PFN 符合 2 MiB 对齐和区间内连续分配的特征。

## 进程级禁用反例

同一台 WSL2 机器、同一份探针和同一全局设置 `always [madvise] never` 下，分别记录解除进程禁用和进程级完全禁用，各三轮。探针用 `PR_GET_THP_DISABLE` 读回设置，512 MiB 映射、写入步长和 `MADV_HUGEPAGE` 调用保持一致。两份记录的探针 C 文件与采样头文件哈希相同。设置仅作用于探针进程。 [Linux 内核 THP 文档](https://docs.kernel.org/admin-guide/mm/transhuge.html#process-thp-controls)

| 写到四分之一，均为 MADV_HUGEPAGE 组 | 进程禁用读回 | 建议返回 | 映射 RSS | 匿名大页 | 本步进程次缺页 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [解除进程禁用](../examples/20261125T110630.221939Z/report.json) | 0 | 0 | 128 MiB | 128 MiB | 64 |
| [进程级完全禁用](../examples/20261125T110657.478995Z/report.json) | 1 | 0 | 128 MiB | 0 KiB | 32768 |

两份记录的 Linux 内核均为 `6.6.87.2-microsoft-standard-WSL2`，所列结果在各自三轮中一致。打开任一进程条件的回放后，展开「同阶段比较进程级开关」。页面对齐同一轮次、阶段和 `MADV_HUGEPAGE` 建议，核对环境、探针哈希与实验条件，然后并排显示结果。每列链接可打开该阶段对应案例，到原文区核对 `condition`、策略返回以及 `smaps`。「下载本步对照证据 JSON」会重新核对两份报告，保存页面读数、实验条件、案例与阶段、探针源码哈希，以及 JSONL 和 `smaps` 的路径与哈希。在 Linux 重新采集时，可分别运行 `python3 work/run_all.py --suite demand512-thp --thp-process allow` 与 `python3 work/run_all.py --suite demand512-thp --thp-process disable`。用 `python -B work/verify_submission.py` 复验内置记录。离线核对已下载的单份文件时，添加 `--process-evidence demand-process-evidence.json`。若原始运行不在工作台默认目录，再用 `--records` 指向原始运行目录的上一级。

## openEuler 双环境复验

2026-11-26 从网页在 openEuler 24.03 LTS 中复做了进程开关对照。两边各跑三轮，每轮含两种映射建议。客体内核为 `6.6.0-28.0.0.34.oe2403.x86_64`，系统 THP 为 `always`。单看使用 `MADV_HUGEPAGE` 的组，写到 128 MiB 时两边的 RSS 都是 128 MiB，建议返回值都是 0。允许组实际用了 128 MiB 匿名大页，进程的次缺页为 64 次，禁用组的匿名大页用量为 0 KiB，次缺页为 32768 次。三轮结果一致。下载项目后可用首页的一键复验命令核对两环境的原文。[openEuler 允许组](../examples/20261126T111928.837850Z/report.json) · [openEuler 禁用组](../examples/20261126T112012.869310Z/report.json)

在官方 openEuler 24.03 LTS x86_64 镜像上启动 QEMU TCG 客体，内核为 `6.6.0-28.0.0.34.oe2403.x86_64`。镜像 SHA-256 为 `c6af522d36d659b66da668cc4eb86b032a9cff05a95a0e37505a63e70ed585dc`。客体启动后从发行版仓库安装 GCC 12.3.1，再将分支 `b855a8a` 的源码传入客体现场编译。采集命令为 `python3 run_all.py --require-openeuler --suite demand512-thp --repeats 3 --timeout 120`。[官方镜像与校验文件](https://repo.openeuler.org/openEuler-24.03-LTS/virtual_machine_img/x86_64/)

[内置 openEuler 实测记录](../examples/20261120T120355.446473Z/report.json)的报告 SHA-256 为 `53118ce1664fbc55b7884aac42794065de71a22cee14cd39649b319ec4f9fea0`。两种环境的探针 C 文件和采样头文件哈希逐字节一致。默认透明大页策略分别为 openEuler 的 `always` 与 WSL2 的 `madvise`。两边分别在同一环境内做对照，每种策略各跑三次并交替顺序。

| 写到 128 MiB | 累计写入位置 | 目标映射 RSS | 匿名大页 | 本步进程次缺页 |
| --- | ---: | ---: | ---: | ---: |
| openEuler 禁用建议，三轮一致 | 32768 | 128 MiB | 0 KiB | 32768 |
| openEuler 请求大页，三轮一致 | 32768 | 128 MiB | 128 MiB | 64 |
| WSL2 禁用建议，三轮一致 | 32768 | 128 MiB | 0 KiB | 32768 |
| WSL2 请求大页，三轮一致 | 32768 | 128 MiB | 128 MiB | 64 |

回放页的「切换同轮实验环境」可在 openEuler 与 WSL2 之间跳转，保留轮次、策略组和阶段。切换后，原文与笔记继续绑定到当前运行编号和报告哈希。

在「对照本轮六个阶段」里，可以并排查看两组的 RSS、匿名大页用量和每步次缺页次数。下载配对 CSV 后，按运行号、案例号、报告哈希和 smaps 哈希即可定位原文，具体见[跨轮核对与 CSV 导出](../work/RUNNER.md#跨轮核对与-csv-导出)。

两种环境共 12 个案例的策略返回值、目标 VMA、采样以及末尾读回均通过校验。四分之一写入时两个组的 RSS 相同，匿名大页与进程次缺页计数不同。结果呈现观测到的分页机制，计数来自 getrusage，适用范围为该探针、当前环境与本次采样阶段。
