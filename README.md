# VMObserve · 重点任务可视化实验台

**[观看演示视频（12 分 17 秒）](https://pan.baidu.com/s/1qvlUF1W4QTzt1glZjBh-Qg?pwd=pgkj)**　百度网盘提取码 `pgkj`　·　[打开第一课](#打开第一课)　·　[参赛技术报告](docs/FOCUS_TECHNICAL_REPORT.md)

**三次 malloc 申请了三个块，为什么只看到两段映射？**

VMObserve 把程序动作、Linux 的原始记录和课内知识放在一起，它是华中科技大学操作系统实验的教学工具，也是 2026 年操作系统设计赛中西部与华南区域赛功能挑战第 5 题「课程实践案例」（`proj5`）的参赛项目。

![3.2 第 4 步选中 p3，区间图和下方的映射行同时高亮，p2 和 p3 位于同一段匿名映射](docs/screenshots/sequence-01m58s.png)

**视频 01:58 · 3.2 第 4 步**　轮流点 `p2` 和 `p3`，图里亮起的块变了，下面高亮的 `maps` 行却没变。这两块内存落在同一段匿名映射里，另一段是 `p1` 所在的堆。

<details>
<summary>视频 05:05 · 3.3 按需调页｜程序还没写到，页就已经驻留了吗？</summary>

![3.3 第 3 步，程序写完前四分之一，页号 32768 还没写到，Present 已从 0 变为 1](docs/screenshots/demand-05m05s.png)

在第 3 步点「#32768 B 段首」。这次实测中，循环刚写到页号 `32767`，下一页的 `Present` 位已经从 0 变成了 1。

</details>

<details>
<summary>视频 08:52 · 写时复制（COW）｜子进程改写后，哪些页还在共享？</summary>

![写时复制第 8 步，页号 0 和 4 的父子页帧号不同，其余 6 个抽样页的页帧号相同](docs/screenshots/cow-08m52s.png)

第 8 步看每张卡片上的物理页帧号（PFN），上方是父进程，下方是子进程。子进程改写了页号 `0` 和 `4`，这两张卡片的上下编号各不相同，其余 6 个抽样页仍由父子进程共享。

</details>

## 打开第一课

在项目根目录用 Python 3.10 或更高版本运行下面的命令，再打开 <http://127.0.0.1:8765>，Windows 上也能回看随仓实测。想自己采集一轮，再按[运行说明](#运行自己的实验)准备 Linux 环境。

```sh
python work/launch.py
```

在首页点击「从第 1 站出发：3.2 连续三次 malloc →」进入第一步，页顶的圆圈按程序执行顺序排列，点哪一步，就看哪一步的程序动作、Linux 处理和实测结果。[网页重点任务目录](http://127.0.0.1:8765/labs/focus) · [重点任务说明](docs/重点任务/README.md)

首页还可以直接看两次 openEuler 页表实测，申请 512 MiB 后，页号 1 的 Present 为 0，写完前四分之一时变为 1。另一份记录逐行对照父子进程的物理页帧号。刚 fork 时抽查的 8 页全部共享，子进程每 4 页写 1 页后，页号 0 和 4 会分开，这两处都能点进采样发生的那一步。[按需调页原文](examples/20261126T124107.942264Z/cases/demand512-1/stdout.jsonl) · [写时复制原文](examples/20261126T123621.058829Z/cases/baseline-16MiB-1/stdout.jsonl)

### 每一节做了什么

| 章节 | 程序做了什么 | 在页面上看什么 |
| --- | --- | --- |
| [3.2 连续三次 malloc](http://127.0.0.1:8765/labs/3.2?replay=sequence) | 依次申请 1 KiB、256 KiB 和 1 MiB，最后释放三块内存 | 第 4 步点 `p2`、`p3` 找到对应的映射，算一遍驻留量（RSS） |
| [3.3 按需调页](http://127.0.0.1:8765/labs/3.3?replay=demand512) | 申请 512 MiB，分三次写到四分之一、一半和全部 | 选中 B 段的第一页，比较程序什么时候写到它、它什么时候已经驻留 |
| [3.3 栈增长与溢出](http://127.0.0.1:8765/labs/3.3?replay=stack) | 给同一个递归程序设置不同的栈上限 | 比较最后一次采到的递归深度和程序退出时的信号 |
| [3.3 大页对照](http://127.0.0.1:8765/labs/3.3?replay=demand512-thp) | 保持写入位置相同，一组禁用透明大页，另一组请求使用 | 写完前 128 MiB 时，比较两组的 RSS、匿名大页用量和次缺页次数 |
| [写时复制（COW）](http://127.0.0.1:8765/#topic=baseline) | 父进程先写满内存，再用 `fork` 创建子进程，让子进程每 4 页改写 1 页 | 按页对照父子进程的物理页帧号（PFN），找出改写后仍然共享的页 |
| [透明大页（THP）](http://127.0.0.1:8765/#topic=thp) | 在 32 MiB 内存里，分别按 2 MiB 和 4 KiB 的间隔写入 | 只写 16 字节时，观察没写到的邻页是否也驻留了 |
| [C 编程实战](http://127.0.0.1:8765/lesson#student-design) | 补全访问循环，把步长从每页一次改成每 4 页一次 | 固定申请 16 MiB，先预测页号 1 的状态，再拿自己的读数核对 |

在 3.2 或 3.3 页底展开「记录本步的预测、观测与解释」，就能保存笔记并导出带个人解释的 HTML 报告，跨轮对照和笔记迁移的方法见[学习步骤](docs/LEARNING_WORKFLOW.md)。

## 给任课老师的一份五分钟演示参考流程

请按照上面的命令打开实验台，下面两份记录都随仓附带，演示时可以直接翻看。

1. **首先引导学生找地址。** 打开[3.2 第四步](http://127.0.0.1:8765/#run=example--20261118T013159.221864Z&topic=sequence&case=0&step=3)，依次点 `p2` 和 `p3`。两个指针各自落在哪个区间？观察高亮的映射行，展开「看 p2、p3 所在的映射行与系统调用记录」，点「对照第三次申请前后」，用两次 `mmap` 的返回地址找共同边界。这份记录里，共用映射的驻留量是 12 KiB，堆映射的驻留量是 4 KiB，合计 16 KiB。看完以后，还可以换一份记录，让学生自己算一次。
2. **再让学生预测一页的变化。** 从首页点「查看写入前后的页表」，先点第②步「申请内存」，看第 1 号页的 Present 位，再问第一次写到它会发生什么。点第③步「写到 ¼」，这个位从 0 变成 1。接下来就可以请学生解释申请 512 MiB 和这一页已经驻留有什么区别。
3. **最后请老师判断：** 学生自己从原文找出共同边界、算出 RSS、解释一页的变化，是否达到了这两项实验的要求？哪一步还需要学生回到终端亲手完成？老师想看学生如何作答时，可以用[试用单和首答复核流程](docs/FOCUS_TRIAL.md)。

## 评委复验内置记录

在项目根目录运行下面的命令，只用 Python 就能复核十份随仓实测，无需重新采集。

```sh
python -B work/verify_submission.py
```

脚本先核对报告和原文的 SHA-256，再从原始记录重算网页上的读数。以 3.2 为例，三个指针只涉及两段映射，脚本各取一次 RSS，核对合计值是否为 16 KiB。

3.3 按同一虚拟地址核对页号 1 的 Present 是否从 0 变成 1，写时复制实验逐页比较父子进程的页帧号，透明大页实验还会检查没写过的邻页是否驻留，以及抽样页的帧号与位置是否相符。

输出中出现 `"status": "passed"` 表示复验通过，若有读数对不上，脚本会指出具体记录并返回非零退出码。[查看实测读数和原文](docs/FOCUS_BASELINE.md)

<details>
<summary>单独核对下载的 3.3 对照文件</summary>

在[进程级大页对照](http://127.0.0.1:8765/labs/3.3?replay=demand512-thp-disable)里展开「同阶段比较进程级开关」，点「下载本步对照证据 JSON」。把文件放到项目根目录，再运行下面的命令。

```sh
python -B work/verify_submission.py --process-evidence demand-process-evidence.json
```

脚本会从原报告重建对照，列出与下载文件不一致的字段。原始记录放在仓库外时，可重复使用 `--records` 指定各个运行目录或它们的上一级，改过名的目录请直接指向具体那一轮，脚本会按原运行编号和报告哈希核对。

</details>

维护者可用 `python -B tests/run_regression.py` 运行 Python、Node、随仓记录和浏览器测试，开发依赖与日志位置见[完整回归方法](docs/REGRESSION.md)。

## 学生 C 编程实战

实验台启动后可直接进入 [C 编程实战](http://127.0.0.1:8765/lesson#student-design)，Windows 上如果已用 Python 3.10 或更高版本关联 `.pyw` 文件，也可以双击根目录的 [打开C编程实战.pyw](打开C编程实战.pyw)。

先用未完成的模板点一次「运行并判题」，看看哪项没通过，再补全 `course_touch`，按[学生任务单](work/lessons/demand/WORKSHEET.md)跑两次。两次都申请 16 MiB，第一次每页写 1 字节，第二次每 4 页写 1 字节。

运行前先猜一猜，第二次循环跳过了页号 1，这一页还会驻留吗？

判题通过后，选中页号 1，对照写入范围、Present 位和映射 RSS，有权限时还能查看 PFN。页面在各阶段结束时采样，次缺页读数统计的是整个进程在这一步的增量。

<details>
<summary>本机判题环境、命令行复做和笔记核对</summary>

网页判题仅供个人在本机练习可信代码，请勿部署成公共判题服务。每次提交一个 `course_touch` 函数，最多 16 KiB，可选 1–5 轮。

- Linux 需采用合并的 `/usr` 布局，安装 GCC、Python 3.10+ 和 util-linux，支持用户命名空间和挂载隔离，隔离失败时判题会停止
- Windows 可用满足上述条件的课程 WSL2 或 Ubuntu，按需用 `VMOBSERVE_WSL_DISTRO` 指定发行版

源码和报告保存在本机任务目录与 `work/runs`，关闭网页后本地服务仍在运行，再次双击即可复用。想在 Linux 终端复做，先把模板另存为 `student.c`，补全函数后在项目根目录运行下面的命令。

```sh
python3 -B work/run_all.py --suite course --course-code student --student-source ./student.c --repeats 1
```

学生可以在 [3.3 课程笔记](http://127.0.0.1:8765/lesson)里引用通过判题的实测，老师收到笔记和原始运行目录后，可用 `python -B work/verify_submission.py --worksheet vmobserve-learning-notes.json --records "完整运行目录"` 核对报告哈希、案例、阶段和选页。

</details>

[两台电脑的复现记录](docs/CROSS_MACHINE_REPRODUCTION_20261202.md)对应冻结提交 `740b716`，涵盖采集、判题、引用实测、切换记录和笔记下载。12 月 18 日的[两次步长实测](docs/evidence/stride-20261218.json)另在 WSL2 上完成。

## 运行自己的实验

在项目根目录运行 `python work/doctor.py` 检查随仓样例和当前环境，已有虚拟机时可用 `python work/doctor.py --profile vm --connect` 测试 SSH 连接，详见[环境自检](docs/ENVIRONMENT_DOCTOR.md)。

在 Linux 上采集 3.2 需要 GCC 和 strace，下面的第一条命令只检查工具，第二条会编译运行并保存本轮的环境、源码和原始记录。

```sh
python3 -B work/run_all.py --suite sequence --check-tools
python3 work/run_all.py --suite sequence
```

已配置项目配套的 openEuler 虚拟机时，可以在 Windows PowerShell 运行 `./work/vm.ps1 retest --suite sequence`，或用 `./work/vm.ps1 retest --suite demand512-thp --repeats 3 --timeout 120` 做三轮大页对照。请分别标注 WSL2 和 openEuler 的结果，QEMU 软件模拟用于验证功能和内存机制。更多参数和导出方法见[运行说明](work/RUNNER.md)。

## 代码从哪里看

| 想看哪部分 | 入口 |
| --- | --- |
| Linux 怎样记录每一步 | [课内实验](work/proj5-course/) · [写时复制](work/proj5-memory-pilot/) · [大页对照](work/proj5-round2/) · [页表采样](work/common/pagemap_probe.h) |
| 如何核对地址、读数和解释 | [运行器](work/vmobserve/runner.py) · [连续分配](work/vmobserve/sequence.py) · [页表核对](work/vmobserve/pagemap.py) · [诊断规则](work/vmobserve/diagnosis.py) |
| 怎样回放和导出 | [本地服务](work/vmobserve/server.py) · [网页](work/vmobserve/web/) · [报告导出](work/vmobserve/export.py) · [内置课例](examples/) |

[课程任务对照](docs/COURSE_ALIGNMENT.md) · [原版 512 MiB 的五次暂停](http://127.0.0.1:8765/lesson#original-demand) · [首次试用单](docs/V071_CLASSROOM.md) · [课程开发记录](docs/COURSE.md)

软件版本 **0.8.3**。[公开仓库](https://github.com/piaoduoduo/VMObserve) · [参赛承诺](docs/COMPETITION_COMMITMENTS.md) · [往届作品对照](docs/NATIONAL_REFERENCE_STUDY_20261116.md)。

## 参赛材料

**演示视频**　[VMObserve · 重点任务可视化实验台](https://pan.baidu.com/s/1qvlUF1W4QTzt1glZjBh-Qg?pwd=pgkj)，百度网盘提取码 `pgkj`。

[参赛技术报告](docs/FOCUS_TECHNICAL_REPORT.md)介绍了课程任务和实现方法。想先看结果，可以直接读[关键实验发现](docs/FOCUS_TECHNICAL_REPORT.md#关键实验发现)，再按下表核对原文。

| 要了解的内容 | 可直接查看的材料 |
| --- | --- |
| 课程任务和特色 | [课程目标](docs/COURSE_ALIGNMENT.md) · [3.2 与 3.3 原课例](docs/FOCUS_BASELINE.md) · [学习步骤](docs/LEARNING_WORKFLOW.md) · [C 实战任务单](work/lessons/demand/WORKSHEET.md) |
| 教学反馈与改进 | [四位同学的反馈](docs/FOCUS_TRIAL.md#初版反馈与改进) · [教师复核流程](docs/FOCUS_TRIAL.md#教师复核的流程) |
| 设计与实现 | [系统架构](docs/ARCHITECTURE.md) · [页表观测](docs/PAGEMAP_OBSERVATIONS.md) · [数据格式](docs/RESULT_SCHEMA.md) · [取消采集与异常恢复](docs/COLLECTION_LIFECYCLE.md) |
| 实验结果与复现 | [验证记录](docs/VERIFICATION.md) · [跨环境实测](docs/evidence/vm-reproduction-20261212.json) · [异机复现](docs/CROSS_MACHINE_REPRODUCTION_20261202.md) · [完整回归方法](docs/REGRESSION.md) |
| 同类方案比较 | [技术报告里的对照表](docs/FOCUS_TECHNICAL_REPORT.md#同类方案对照) · [全国作品与源代码](docs/NATIONAL_REFERENCE_STUDY_20261116.md) · [区域赛作品](docs/REGIONAL_COURSE_COMPARISON.md) |
| 人员与工具 | [三名队员的历史贡献](docs/TEAM_README.md) · [AI 使用说明](docs/AI_USAGE.md) · [协作与复核](docs/COLLABORATION.md) |
| 开发历史 | [立项分析、设计与验收](docs/history/README.md) · [交接记录](docs/history/HANDOFF.md) |
| 来源与许可 | [参赛承诺](docs/COMPETITION_COMMITMENTS.md) · [代码许可](LICENSE) · [授权说明](NOTICE) · [课程文件与参考资料](docs/SOURCES.md) |

## 许可证

© 2026 怎么分都队及 VMObserve 贡献者。

- 队伍原创源代码采用[木兰宽松许可证第 2 版（MulanPSL-2.0）](LICENSE)。
- 队伍原创的实验讲义、技术文档和答辩材料采用[知识共享署名－相同方式共享 4.0 国际许可协议（CC BY-SA 4.0）](https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hans)。

课内示例、教学骨架和引用的第三方材料保留各自的权利归属，复用时可按文件查阅[授权说明](NOTICE)和[课程来源对照](docs/SOURCES.md#课程代码来源)。
