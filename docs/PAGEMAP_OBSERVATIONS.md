# 页表观测与实测对照

**程序只写到页号 32767，为什么下一页已经驻留了？**

在首页点「查看写入前后的页表」，选中 B 段第一页（页号 32768），从「申请内存」翻到「写到 ¼」，再看「写到 ½」。[这次 openEuler 实测](../examples/20261126T124107.942264Z/cases/demand512-1/stdout.jsonl)跟踪的是同一个虚拟地址 `0x7feb7d1aa000`。

| 阶段 | 实验循环已写到这一页 | Present | 8 个抽样页中已驻留的页数 |
| --- | --- | ---: | ---: |
| 申请后 | 否 | 0 | 1 |
| 写到 ¼ | 否 | 1 | 5 |
| 写到 ½ | 是 | 1 | 7 |
| 全部写完 | 是 | 1 | 8 |

**写到 ¼ 时**，循环写了 32768 个位置，页号从 0 数到 32767，所以下一页的 `expected_written` 仍为假。探针从 Linux 读到的 `present` 已经为真，说明这页已经驻留，光看 Present 无法判断循环写到了哪里。

[这一步的 smaps](../examples/20261126T124107.942264Z/cases/demand512-1/smaps.stderr.txt)记录了 128 MiB 匿名大页。页号 32767 和 32768 落在同一个 2 MiB 对齐区间，程序写入区间内的某一页时，内核可能把相邻页一并映射进来。想验证这个解释，可以[保持写法不变，切换大页策略](FOCUS_BASELINE.md#openeuler-双环境复验)。

<details>
<summary>查第 32768 号页的原始条目和读取权限</summary>

[C 探针](../work/common/pagemap_probe.h)在每个阶段结束时，用 `pread` 从 `/proc/<pid>/pagemap` 读取指定页的 8 字节条目，无需访问目标页内容。下面这条记录来自「写到 ¼」时的 `entries` 数组，只能看到采样时的状态。

```json
{
  "page_index": 32768,
  "vaddr": "7feb7d1aa000",
  "label": "B 段首",
  "expected_written": false,
  "raw_hex": "818000000001afaa",
  "present": true,
  "swapped": false,
  "file_shared": false,
  "soft_dirty": true,
  "pfn": "1afaa"
}
```

`raw_hex` 保存内核导出的 64 位原始值，其中第 63 位表示驻留，第 62 位表示换出，第 61 位对应 `file_shared`，第 55 位对应 `soft_dirty`。核对实验循环实际写过哪些位置，要看步长和写入范围，`soft_dirty` 无法区分是哪次写入。

报告沿用 `vmobserve.run/v1`。探针把 `kind=pagemap` 事件写进 `stdout.jsonl`，解析器按阶段、进程角色和 PID 匹配后，保存在 `case.data.samples[i].pagemap`。早期记录没有这项数据，回放时仍可看 RSS、PSS 和缺页次数。

| 字段 | 含义 |
| --- | --- |
| `source`、`page_bytes` | 读取的进程文件和基础页字节数 |
| `region_start`、`region_pages` | 目标起点向下对齐后的虚拟页首地址，以及覆盖这段内存所需的基础页数 |
| `sampled_count`、`present_count`、`swapped_count` | 本次抽样、驻留和换出页数，只统计 `entries` 中的页 |
| `status` | `available` 表示读到条目，`unavailable` 表示无法打开文件，`error` 表示读取失败。申请前或释放后没有活跃的分配块，记为 `unmapped` |
| `reason` | 记录无法取得读数的原因，例如权限不足、读取错误或本步没有活跃分配 |
| `pfn_access`、`cap_sys_admin` | 页帧号是否可用，以及探针读到的有效能力位 |

只有驻留页的低 55 位才按物理页帧号（PFN）解释。探针读取 `/proc/self/status` 中 `CapEff` 的第 21 位，结合条目实际内容决定是否显示帧号。

- `visible` 表示探针具有 `CAP_SYS_ADMIN` 且所有驻留样本都读到非零帧号，`pfn` 用十六进制字符串保存。
- `masked` 表示驻留页的帧号不可用。缺少权限时标记 `requires_cap_sys_admin`，能力位未知或有权限却未读到有效帧号时标记 `pfn_not_disclosed`。
- `not_applicable` 表示这一步没有可比较的驻留页。帧号被屏蔽、页面未驻留或已换出时，`pfn` 为 `null`，换出信息不能拿来比较帧号。

申请前和释放后的 `unmapped` 只说明没有可抽样的分配块。要看 `free` 后旧地址是否仍处在某段映射内，另查该阶段的 `smaps`。接口定义见 [Linux pagemap 文档](https://docs.kernel.org/admin-guide/mm/pagemap.html)。

</details>

<details>
<summary>比较写时复制的父子页帧、透明大页的邻页和各实验的抽样位置</summary>

在[写时复制的 openEuler 原文](../examples/20261126T123621.058829Z/cases/baseline-16MiB-1/stdout.jsonl)中，父子进程在两个管道同步点停下，父进程分别读取双方的页表记录。子进程每 4 页改写 1 页，下面选出两页作对照，帧号用十六进制表示。

| 页号 | 子进程改写 | 刚 fork 时父 / 子 PFN | 改写后父 / 子 PFN |
| ---: | --- | --- | --- |
| 0 | 是 | `38b4a` / `38b4a` | `38b4a` / `25f91` |
| 1 | 否 | `36c1c` / `36c1c` | `36c1c` / `36c1c` |

抽查的 8 页里，子进程改写了页号 0 和 4，只有这两页换了物理页帧，父进程仍保留原来的帧，没改写的页号 1 仍由父子共享。

[32 MiB 稀疏写实测](../examples/20261203T120213.644315Z/cases/thp-sparse-on-1/stdout.jsonl)在 16 个 2 MiB 区间各写 1 字节，6 个抽样页中只有页号 0 和 512 被写到。禁用大页时只有这两页驻留，请求大页后 6 页都驻留了。首帧对齐和帧号间隔可以辅助判断，整段映射实际用了多少匿名大页仍要看 `smaps` 的 `AnonHugePages`。

| 实验 | 抽样位置 | 要核对的问题 |
| --- | --- | --- |
| [3.3 按需调页](../work/proj5-course/group3_demand.c) | 512 MiB、4 KiB 基础页时取 0、1、511、32767、32768、65535、65536、131071 | 越过 A、B、C 段边界前后，哪一页先驻留，哪一步才写到 |
| [写时复制](../work/proj5-memory-pilot/memory_probe.c) | 起始 8 个基础页，父子进程按同一页号比较 | 刚 fork 时共享的页中，哪些在子进程改写后换了页帧 |
| [透明大页](../work/proj5-round2/thp_probe.c) | 4 KiB 基础页时取 0、1、256、511、512、513，跨过第一个 2 MiB 边界 | 只写区间首字节时，没写到的邻页是否也驻留 |
| [C 编程实战](../work/proj5-course/allocator_probe.c) | 按申请大小和步长选取起始页、页号 1、下一写入位置所在页、四分之一处、中点和末页，去掉重复与越界页号 | 把步长改成 4 页后，页号 1 的读数怎样变化 |

</details>

<details>
<summary>查网页、导出和诊断规则对应的代码</summary>

[3.3 视图](../work/vmobserve/web/course-views.js)跟踪同一虚拟地址，[拓展视图](../work/vmobserve/web/memory-views.js)比较父子页帧或两种大页策略。两处都用[页表显示模块](../work/vmobserve/web/pagemap-view.js)处理页号、驻留状态和帧号。原文入口按阶段和进程角色定位到对应的 JSONL 行。

[导出模块](../work/vmobserve/export.py)在 HTML 中列出采样摘要，JSON 保留逐页明细。通用 CSV 的 `pagemap_status`、`pagemap_sampled`、`pagemap_present` 和 `pagemap_pfn_access` 分别记录采样状态、样本数、驻留数和帧号可见性。读取失败时，驻留数留空。字段说明见[结果格式](RESULT_SCHEMA.md)。

[页表校验](../work/vmobserve/pagemap.py)从探针条件重算页号、地址和写入范围，再用 `raw_hex` 核对各状态位和可见的 PFN。[诊断规则](../work/vmobserve/diagnosis.py)在此基础上判断每条结论有多少证据。

| 规则 | 何时可以确认 |
| --- | --- |
| `demand_pte_present` | 3.3 原课例四个活跃阶段的抽样页均可读、未换出，并且驻留状态逐页符合循环覆盖范围。上面的样例恰好有例外，因此保留实测并标明这条规律证据不足 |
| `anonymous_zero_page` | 初次只读的字节和为 0，映射的 RSS 和私有脏页均为 0，至少两个驻留样本有相同的非零 PFN。帧号不可见时，可依据缺页和映射读数给出可能解释 |
| `cow_pfn_split` | 对照前后四份父子采样，确认起初同帧、父帧未变，且分开的页恰好是子进程改写过的抽样页。子进程不写时用 `cow_pfn_shared_control` 单独核对 |

页面计算可用[前端用例](../tests/test_pagemap_view.mjs)检查，随仓实测可用 `python -B work/verify_submission.py` 复核。[11 月 26 日的设计记录与双环境实测](history/PAGEMAP_PTE_PLAN.md#6-本地实测与回放)保留了当时的采样条件和运行编号。

</details>
