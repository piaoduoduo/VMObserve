# 怎么分都队 · 三名成员的历史贡献

2026 年操作系统设计赛中西部与华南区域赛 · 功能挑战第 5 题「课程实践案例」

整理于 2026 年 12 月 19 日，覆盖公开主线和录制版的合并记录。

| 成员 | 主要工作 | 可以直接核对的结果 |
| --- | --- | --- |
| 曲威旭（队长） | 选定教学问题，统筹内存观测、诊断、跨环境验证和版本整合 | [页表观测](PAGEMAP_PTE_PLAN.md) · [技术报告](FOCUS_TECHNICAL_REPORT.md) |
| 岑栋海 | 把实验回放做成可预测、可对照、可提交代码的练习 | [原文练习与复核](../work/vmobserve/web/practice-review.js) · [网页判题](../work/vmobserve/student_sandbox.py) |
| 丁俊文 | 解决安装自检、跨机复现、任务中断、笔记恢复和课程导航问题 | [环境自检](ENVIRONMENT_DOCTOR.md) · [异机复现](CROSS_MACHINE_REPRODUCTION_20261202.md) · [统一回归](REGRESSION.md) |

## 曲威旭

- **选题与教学设计。** 从华科操作系统课内实验中选出连续三次 `malloc` 和按需调页，保留写时复制、透明大页作为拓展。提出按真实程序顺序拆步，每一步都回答“程序做了什么、Linux 怎么处理、测到了什么”。推动页面默认展示一份实测，把换记录和重跑收进次级入口。见 [354b3cf](https://github.com/piaoduoduo/VMObserve/commit/354b3cf4eb6356bab3f8bffd865a128c4b41bae1) 和 [6621f04](https://github.com/piaoduoduo/VMObserve/commit/6621f04dd64bda073de563d7029b913d3b7cad18)。
- **采样和解释。** 组织接入 `/proc/self/pagemap`。在 [3.3 探针](../work/proj5-course/group3_demand.c)中跟踪同一虚拟页，在写时复制实验中对照父子页帧。权限不足时仍可读 Present，受限的物理页帧号留空。合入探针、后端校验、诊断与页面，选入可复核的 openEuler 实测。见 [a240ea1](https://github.com/piaoduoduo/VMObserve/commit/a240ea1b39ab6c1629924ea91c764a0742811a49) 和 [376ec5d](https://github.com/piaoduoduo/VMObserve/commit/376ec5d88872352ebbb058af4d474521d5083983)。
- **整合与复验。** 合并两位队友的工作，修正 3.2 导出读数和 3.3 笔记回跳。根据试讲意见精简页面，组织在 openEuler 和 WSL2 复跑相同实验。见 [91e8ff9](https://github.com/piaoduoduo/VMObserve/commit/91e8ff9f72463af9256198c9edf90237a6ac263e)、[7732437](https://github.com/piaoduoduo/VMObserve/commit/7732437fa8d3dd2e32892ce2faffda0cb71c9ebf)、[5654f07](https://github.com/piaoduoduo/VMObserve/commit/5654f07c6afc8601360b2b6657671ef0100b7aac) 和[跨环境记录](evidence/vm-reproduction-20261212.json)。录制分支 `296b512` 又分开了整组与逐页草稿，纠正了判题失败后的记录选择和 `mmap` 标注。

## 岑栋海

- **从读数到判断。** 增加实验笔记、阶段对照和学习记录导出。学生先找出 p2、p3 所在的区间，再判断该段的 RSS 要加几次。3.3 可以逐轮对比同一写入阶段，下载配对数据。见 [8440cd6](https://github.com/piaoduoduo/VMObserve/commit/8440cd6d25d0ac33cddcb504d42fc29d9db46f0e)、[054d8c4](https://github.com/piaoduoduo/VMObserve/commit/054d8c48bc53a70f9a6226b1732f0a0df49dae67) 和 [bcadb93](https://github.com/piaoduoduo/VMObserve/commit/bcadb93255039f023702f39e7ce54daca327636b)。
- **从预测到复核。** 加入首次作答、教师复核、进程级大页禁用对照。把预测绑定到所选虚拟页，给写时复制和大页实验增加预测反馈。归档 [VM-01 反馈](trial-feedback/2026-11-30_VM-01_试用反馈原件.txt)，同日将翻步按钮固定在页面底部。见 [0afb2a8](https://github.com/piaoduoduo/VMObserve/commit/0afb2a8eb24c11bd9b6879314a470b2a665974e3)、[4e44c8b](https://github.com/piaoduoduo/VMObserve/commit/4e44c8ba724c946d051b09b16c4b6b69324e4067)、[52d15aa](https://github.com/piaoduoduo/VMObserve/commit/52d15aac481eb1031655ae382834bc1990c9e3e9)、[9c37787](https://github.com/piaoduoduo/VMObserve/commit/9c3778759918eed894b9a86da0f878ee9e3de696)、[4e58465](https://github.com/piaoduoduo/VMObserve/commit/4e584655e55579abaf500a6c3485b8fa99a8e75f) 和 [05e80e1](https://github.com/piaoduoduo/VMObserve/commit/05e80e1f92515fc1786bf33be24af1f1557ae89f)。
- **从示例到学生程序。** 实现分阶段检查、网页内隔离运行和写入步长实验。学生可以比较每页写一次和每四页写一次的页表、RSS 与次缺页。整理交付索引和可见浏览器回归记录。见 [8a3e369](https://github.com/piaoduoduo/VMObserve/commit/8a3e369c8c33dd4bf2fae170c463efc692f942a1)、[e8c68a6](https://github.com/piaoduoduo/VMObserve/commit/e8c68a6c252b08eab3372e18726c1fe1726a0bd3)、[13f82ff](https://github.com/piaoduoduo/VMObserve/commit/13f82ff3ba9cf3d6684d5ca35e36a1fb01dacdac)、[959c7f8](https://github.com/piaoduoduo/VMObserve/commit/959c7f8d74b7865d49d3abf3d4cbad1050a82e53) 和 [bd7fbff](https://github.com/piaoduoduo/VMObserve/commit/bd7fbffd1158a6efbdf3d76ac93d063da40625d8)。

## 丁俊文

- **1.环境与复现。** 开发[独立自检工具](../work/vmobserve/doctor/)，把环境依赖和启动条件分开检查。整理冻结版本在两套环境中的采集、判题和网页下载验收，保留运行编号与归档哈希。见 [fe52ac8](https://github.com/piaoduoduo/VMObserve/commit/fe52ac87c187be6cab26e24a8815027e603c9971)、[ab86319](https://github.com/piaoduoduo/VMObserve/commit/ab86319af2b710bc9a369f331b7845456b87dac3) 和[异机复现摘要](evidence/cross-machine-20261202.json)。
- 2.**测试与故障恢复。** 把 Python、Node、浏览器、下载文件复核放进[同一条回归命令](../tests/run_regression.py)。完善取消采集后的进程清理和异常恢复，让页面准确显示任务状态。见 [f1eee0a](https://github.com/piaoduoduo/VMObserve/commit/f1eee0a5efccd889053b0ab6e9c2e4a47e2b894d)、[60db119](https://github.com/piaoduoduo/VMObserve/commit/60db119112e7e2446904034029d7da075d9ac81e) 和[任务恢复设计](COLLECTION_LIFECYCLE.md)。
- 3.**学习连续性。** 实现课程笔记导入与恢复，按原报告和案例找回记录。统一目录、前后实验跳转和高亮，改善 3.3 课内练习链接及操作入口。见 [1433d22](https://github.com/piaoduoduo/VMObserve/commit/1433d22d70d0d6676ec892f438feceecef034424)、[6dd9f18](https://github.com/piaoduoduo/VMObserve/commit/6dd9f18be62a1382371036ce6a40eb33dca40132) 和 [30fe0a0](https://github.com/piaoduoduo/VMObserve/commit/30fe0a0d932777427c63c9467cddfbd77ad3ac94)。

以 3.3 为例。曲威旭确定要对照同一页的两件事，页面是否驻留、循环是否已经写到。岑栋海把这个问题做成选页预测，并让记录能追到页表和代码。丁俊文补上笔记恢复、导航和整套回归。最终整合时，团队又验证了来回切换页号 1 和 32768、导入旧备份、返回原步骤的过程。

代码生成、文档撰写和部分验证有 AI 参与。具体分工见 [AI 使用说明](AI_USAGE.md)。在保留 Git 历史的仓库里可运行 `git show --stat a240ea1` 或替换为上面的任一提交号。
