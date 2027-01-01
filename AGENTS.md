# SpeakNatural (OralEnglishAI)

面向中文母语者的英语口语练习工具。说/写一句英文 → 模型改成地道表达 → 朗读 → 存成学习档案，
积累之后可以复习自己的语法习惯。

界面文案、注释、commit message 一律用中文。

## 现在的状态

- worker/ 已通过 GitHub master 连接 Cloudflare Workers Builds，生产域名 speaknatural-pilot.duskreaper123.workers.dev。独立 FastAPI 0.141.1 服务尚未接入扩展。线上私测验证通过，首次翻译返回 502，改为 openai/gpt-oss-120b 后仍返回 502。已同步 wrangler.toml，新增 Groq 鉴权、模型、参数、网络和响应诊断，仅返回预设分类及上游状态码。7 项隔离测试与 Wrangler 打包预检通过，已从线上确认 GitHub 自动部署和请求阶段诊断。本地 workerd 验证当前兼容日期拒绝 redirect=error，已改 manual 并拒绝 3xx，待复测实际速度。此 Mac 访问 workers.dev 需要系统代理。原 worker/bench.py 对比测速须显式设置 GROQ_MODEL=openai/gpt-oss-120b，默认不走代理。

- Chrome 0.3.10 源码版，安装版仍为 2.3.5。短标签本地、智能首批最多 8 条，成功后可合至 16 条。全局最多并发两批，本地及智能合计最多一批。隐藏或结束时暂停正文观察，结束撤回排队正文。最多保留一个普通、两个授权空闲翻译连接。单词本顶部 × 和外部点击都能关闭，随手记不变。主动选中上次答错且到期的已存词时，复用 web/notebook.py 的收录状态，和收录满十条的提醒合计每天最多一次。需要重载扩展并刷新页面，提醒需新源码组件，旧安装版没有到期字段。
- Chrome 无头模拟 48 个菜单项，固定每批 80 毫秒，6 批降至 4 批。15 页模拟 14 页隐藏，3 秒渲染主线程合计 1.71% 降至 0.96%，隐藏页零绘制。详见 chrome/bench_reader.py。chrome/bench_local.py 本机 4B MLX 16 个菜单项完整，Study 存在误译。chrome/bench_host.py 独立组件握手单进程 RSS 约 81 MiB，含共享页。未在 Windows 和真实多页连续浏览验证。

- Chrome 0.3.9 和安装版 2.3.5。划词与单词本朗读共用新策略，词条直接用 Edge TTS，例句和原句优先用已授权 Groq Orpheus（最多 200 字符），缺少授权标记或合成失败改用 Edge TTS。严格仅本地、拒绝凭据、超出 1200 字符或联网不可用时只用设备英语语音。MP3 和 WAV 共用本机缓存。智能翻译未启用密钥时仍由后端判断翻译策略，允许独立使用免密钥的 Edge 朗读。更换安装版需重载扩展并刷新，源码版重载扩展即可重新唤起组件。
- 60 项后端、26 项 Chrome 测试通过。实测 Edge TTS 两组英文样本音频可解码且重放命中缓存，Mac 安装版也已通过原生握手、实际合成及缓存测试。Groq 用模拟响应，Windows 安装包已通过完整性检查，仍待真机验证。

- 安装版 v2.3.4 内置扩展 0.3.8 和 web/reader_bridge.py。安装后从「设置与更新」点「连接 Chrome 扩展」，确认后注册当前用户的固定来源并展开 SAVE_DIR/ChromeExtension，Chrome 仍需手动加载。已加载同一版本的开发目录可保留。已有源码注册仅在用户确认后切换，开发调试用 chrome/register.py。安装版中扩展请求直接唤起 App 或学习中心，不再调用源码浏览器版。遇到已有网页服务先询问是否切换，确认后复核实例、退出并重新获取锁。
- Mac 通过随包主程序处理本机消息，Windows 使用内嵌解释器的 SpeakNaturalHost.exe 和限定文件名的 sitecustomize 入口。打包须使用含 pywebview 的环境及隔离占位密钥。Mac 已验证安装包签名、DMG、隔离目录 8790 端口握手、启动与重复激活、退出释放。Windows 已构建且通过压缩包完整性检查，未运行 Windows 真机，CI 的 check-package.cjs 新增握手验证。59 项后端和 25 项 Chrome 模拟测试通过，无真实 Groq 凭据测试。安装包仅在 dist，未发布。

- Chrome 0.3.8 本地源码版。标题 SpeakNatural / Immersive Translator，摘录本更名为单词本，补齐跨页出处。单词、短语用设备语音，例句和原句在允许 Groq 且启用系统凭据时优先 Orpheus，最长 200 字符，失败或仅本地时用设备英语语音。生成的音频在 reading-audio 缓存，最多 64 条或 48 MB。随手记清空仅删除 memo: 前缀，面板内 10 秒可撤销。需重载扩展并刷新。Groq 使用模拟响应验证。

- Chrome 0.3.7 本地源码版，合入 0.3.6 的摘录本和自动浮窗。Chrome 重载扩展并刷新，首次在面板勾选「新网页自动显示猫头鹰」并授权。auto.js 只启动收起的浮窗，启用翻译才创建正文观察器。可本页或本站隐藏。摘录本使用设备英语语音，按词条、释义、搭配、例句、用法、原文分层。当前后端 recent 未返回站点，暂只在本页列表显示出处。
- 随手记由 chrome/extension/memo.js 使用 chrome.storage.local 分条保存，不经大模型，不进入学习中心。支持置顶、搜索、复制、删除撤销、TXT 导出，七天前非置顶项折叠。新增 chrome/test_widget.py 的四项隔离测试已通过，权限和语音均模拟。旧 chrome/test_reader.py 的「笔记本」定位及用法断言待授权同步，后端和小模型对比尚未改动。已用四组模拟英文实测本机 4B MLX。

- Chrome 0.3.5 本地源码版。全文翻译和原文模式划词均自动显示简释，按词和原句复用详情及进行中的查询。首次缺失会将选文和原句交给当前引擎。菜单默认只露猫头鹰，展开显示全文翻译中，翻译看书、划词用放大镜、同时开启时用放大镜看书。气泡随贴边方向翻转。旧扩展上下文失效时停止当前会话并提示刷新。21 项隔离 Chrome 测试通过，含模拟上下文失效，未用真实模型。重载扩展后刷新旧网页，无需重启后端。

- Chrome 0.3.4 本地源码版。单击网页猫头鹰切换全文翻译与结束翻译，拖动仍可贴边。启用翻译或划词时显示看书动画。划词总开关旁可选选中划词、指向划词。指向链接和按钮按单词矩形定位，原文搭配单列。解释卡在结果返回后约 3 秒未悬停收起。
- 0.3.4 划词详情按选文和原句复用，短译文不算完整解析。更多解释和 Save 共享查询，按所选引擎发送原句，搭配、例句和用法分行写入原语境。旧笔记可手动补充解释。已用模拟模型和隔离笔记库测试，真实模型和实站待复核。重启运行中的源码后端，重载扩展并刷新网页。

- Chrome 0.3.3 本地源码版。浮窗竖向工具栏含划词、原文与双语、指向、笔记本、打开软件及设置。owl.js 独立画布在观察、滚动陪读、闲置打盹之间切换，隐藏页面停画，尊重减少动态效果。双语划词仅高亮原文，分类自动处理。Shift 指向或启用连续取词，停留 400 毫秒识别普通文字和可见链接、按钮。更多解释复用本页和已有笔记，朗读仅用设备英语语音。
- 0.3.3 停用查询次数，原 seen 表留存但不再读取或写入。首次 Save 后，再次主动划选已收藏的网页表达约 1.1 秒或点更多解释自动追加不同原句，纯悬停不保存。按表达和句子去重，不改变已存的复习深度、日期和题目。笔记本可浏览本页、今日、最近各 30 个语境。打开软件优先复用运行中的实例或启动已安装 Mac 应用。笔记本进入学习中心时若无服务则启动源码浏览器版，需在设置中退出，已运行桌面窗口时唤起该窗口。旧安装版 2.3.2 不含网页笔记，测试新版前先退出旧版。重启源码后端，重载扩展后刷新网页。

- Chrome 0.3.2 与桌面端 2.3.3 为本地源码版，未打包。翻译范围统一全页，浮窗划词独立开关。双语划词只定位译段，原文划词按需生成一次简释，搭配补全和选区分类使用本地规则，可改类型。Save 保存后预览，3 秒后未悬停收起，每天最多一次提示。关闭页面不阻拦，不发送系统通知。
- web/notebook.py 使用 SAVE_DIR/reading.sqlite3 跨进程共享本地查询次数、网页语境与复习记录。已有生词本只读复用。学习中心保留旧档案，新增网页笔记搜索、移除和三级开放情境练习，每轮 1 至 3 题，整轮出题和批改各一次，按 archive 策略执行，题目去重后保存。模拟测试见 web/test_notebook.py 和 chrome/test_reader.py。新版需重启源码服务，在 Chrome 重载扩展后刷新页面。

- Chrome 0.3.1 本地源码版已增加浮窗划词，点「只打开浮窗」可不发送网页内容。修复 CSS 菜单切换与残留，短文本本地和智能最多 8 条、仅云端最多 16 条，合计仍限 4500 字符。用量与缓存中可按站启用导航短译文缓存，默认关闭，7 天有效。浏览器测试用模拟菜单与模型，昆士兰大学实站待复核。
- 桌面启动环境检查仅读取启用标记。旧版系统密钥需在新版设置点一次「启用已有密钥」。Chrome 智能沿用桌面答疑策略，未启用系统密钥时界面使用本地并锁定仅云端。扩展禁止借用源码密钥，每批复核路由及启用版本。此变更需重启源码后端，旧安装包未包含。

- Windows AMD64 用户确认 v2.3.2 升级后语音转写正常。Chrome 0.3.0 的仅云端受桌面端答疑仅本地限制，云端失败不回退。正文含行内链接时按完整句处理，导航与页脚内的并列链接单独翻译，超长段按句或词分批后合并。切换翻译范围保留当前连接与缓存。浏览器回归测试见 chrome/test_reader.py，需要 Playwright 和 Chrome。

- web/cloud_service.py 提供会话级客户端来源，扩展同一连接按平台复用授权。拒绝后本页暂停云端，按原策略决定能否回退本地，拒绝不得绕回源码密钥。仅本地不访问钥匙串。统一托管服务尚未部署，不在扩展内放密钥。扩展更新后需在 Chrome 重新加载，再刷新网页。

- v2.3.2 锁定 PyAV 18.0.0，兼容 faster-whisper 1.2.1。构建及 Windows 安装后使用 .github/check-audio.py 解码 WebM/Opus 样本，无需下载模型。转写失败在当前输入框旁回放、重试，临时录音在成功、清除或新录音时释放。

- 本地试用的 Chrome 双语阅读扩展在 chrome/extension，独立于 v2.3.1 发行包。macOS 在仓库根目录运行 venv/bin/python -B chrome/register.py 注册当前用户的 Native Messaging 组件，再在 Chrome 加载该扩展目录。固定扩展公钥与 web/chrome_host.py 的来源限制配套，移动仓库后需重新注册。仅点击翻译时工作，跟随英语答疑策略、仅本地或仅云端，复用源码模型和凭据，原文及译文只在当前页内存缓存。扩展 0.3.0 默认全页翻译，支持导航、页脚、按钮和普通表格，可切换仅正文。按视口及 DOM 变化增量处理，缓存最多 500 项，浮窗拖动后贴边。未支持 PDF、跨框架和 Windows 注册。验证用 venv/bin/python -B -m unittest web.test_chrome_host web.test_learning web.test_release。

- 单词、长难句、表达批改的结果底部采用吸底操作行。右侧主题色按钮进入下一条，左侧轻量书签整理笔记，保存成功短暂提示下一步。答疑在对话上方沿用同一组按钮。

- v2.3.1 默认智能、云端优先，首次下载与本地推荐统一为苹果芯片 qwen3.5:4b-mlx、Windows qwen3.5:4b。保留用户偏好。预计来源位于页脚版本号右侧，设置中提示向管理员索要 API Key。

- v2.3.0 按用户授权，浏览器和安装版模型策略统一由 web/routing.py 读取 SAVE_DIR/model-routing.json。无配置默认智能，原表达批改的本地优先偏好保留到用户首次选择新策略。仅本地、仅云端不允许跨端兜底。按模块可为五个模块选择智能、本地优先、仅本地或仅云端，支持指定云端平台或模型。本地模型名沿用 local-models.json。策略文件解析失败时限制为仅本地并提示重选。
- web/static/routing.js 显示当前策略和预计来源，回答角标显示实际模型与切换原因，保留原云端额度悬停。仅本地模式停用联网实时字幕和 Edge 朗读，仅尝试设备本地英语语音，Whisper 仍按需启用。划词和长难句共性分析使用发起模块的策略。模型策略对新请求生效，已发出的请求不撤回。设置不导入开发密钥。

- v2.2.2 修复多句批改缺少地道版的问题。web/structured.py 维护批改、出题、判题、评分四种 JSON Schema 和校验。web/engine.py 对同一来源格式失败最多再生成一次，优先补缺，不跨平台拼接，不将断流内容当成完整答案。只记录任务、轮次和预定义字段类型。只有双版本齐全才自动保存和朗读，失败后显示可用的一版并保留输入。测验未知判定不推进、越界分数不写回，评分失败可原地重试。长难句和答疑未完成的首轮不允许存为完整笔记。
- v2.2.2 本机 4B MLX 在三个场景实测两句 3D 打印机原文，单词查询与测验、英语答疑、长难句、档案分析分别实测。回归测试含断流、缺字段补全、无效成绩保护和来源隔离。云端回退使用模拟测试，仍需真实账号验证。

- v2.2.1 修复安装版把本地模型写死为 qwen3.5:4b 的问题。web/models.py 读取本机 Ollama 的 tags 和 show，根据能力排除向量及远程模型，旧服务无能力字段时按名称筛选。苹果芯片优先 MLX，其余平台优先普通版。默认和分模块选择保存在 SAVE_DIR/local-models.json，已选模型暂不可用时依次回退到默认、自动推荐，不覆盖偏好。表达批改使用 JSON 模式，区分连接、配置、调用和格式问题，回答角标保留 -mlx。
- 设置支持 Groq、Cloudflare 及其账户 ID。web/credentials.py 仅用 keyring 的 Mac 钥匙串或 Windows 凭据管理器，按平台单独保存、替换和移除，禁止在页面回显或回退到明文文件。源码版仍可使用原配置。测试通过模拟凭据验证保存和删除，不触碰个人密钥。运行回归测试使用 venv/bin/python -B -m unittest web.test_learning web.test_release。
- 页首猫头鹰使用透明的 web/static/logo.svg，去掉背景，常规宽度 46px，窄屏 38px。应用图标和标签页图标保留原配色。

- v2.2.0 按本轮授权改为 pywebview 独立窗口。安装版由 web/desktop.py 在主线程管理窗口，本机服务在工作线程。关窗即退出，设置退出和更新也会关窗，重复启动通过受保护的 /api/activate 唤起原窗口。Mac 使用 WebKit，Windows 使用 WebView2，缺失时询问是否打开微软下载页。web/mac_menu.py 仅留作历史参考。源码 run_web.py 仍使用浏览器，BROWSER=true 用于无界面检查。日志位置为 macOS ~/Library/Logs/SpeakNatural 或 Windows %LOCALAPPDATA%/SpeakNatural。
- 学习档案目录不变。独立窗口和外部浏览器的本地偏好、草稿互不共享，首次使用默认墨黑金。Mac 已测试原生关闭与端口释放、重复启动、服务退出、签名和录音接口可用性。未实际录音，Windows 安装包已解包检查，仍需 x64 和 ARM64 真机验证。

- 发行构建在隔离的干净源码目录执行。Mac 使用占位 API_KEY.py 和 build_web.py --mac-installer，输出 Apple Silicon DMG。Windows 通过 build_web.py --windows-installer 调用 uv 和 NSIS，集成经校验的官方 Python 3.13 嵌入版和 x64 依赖。安装器名称与 web/updates.py 对应。端到端测试见 web/test_release.py 与 .github/check-package.cjs。

- v2.0.0 按用户授权修改 run_web.py、build_web.py 和 web/。同一用户同一端口配置只启动一个进程，设置页可退出。版本与启动时间在页脚。设置可连接 Ollama、跳官网、确认下载 qwen3.5:4b。未配置密钥的发行版跳过占位云端。
- web/updates.py 按程序内版本检查 GitHub 正式版，安装版启动自动检查，用户确认才下载。核对仓库、版本、系统、大小及 SHA-256 后交给系统安装器，源码版用 Git 更新。v1.3.8 旧更新器只认 ZIP，需手动安装一次，原学习数据目录沿用。

- 柿子橙配奶油黄的歪头猫头鹰（3 号方案）用于页首、标签页、应用图标，矢量源为 web/static/logo.svg，主题可选跟随系统的原纸、松柏绿、雾霭蓝、午夜紫、墨黑金，默认墨黑金，选择记在当前窗口所属的网页存储中。

- 每次模型回答附本次来源，悬停云端模型查看生成时的剩余额度和重置时长，未返回时明确提示。英语答疑历史保留来源快照。本机和没有可靠额度的服务只显示平台和模型。
- 表达批改拿到完整双版本后自动保存，失败可重试。追问笔记复用 record_id。单轮保留分析原文，多轮按有效回答数和知识点调整总结详略，近期练习按正文高度展开。

- 浏览器版使用「词典杂志」布局，单词默认首页，五个模块等宽图标导航。原纸主题跟随系统浅色和深色，窄屏单栏。
- 五个模块首次进入随机展示本机历史，可换一条，不自动请求模型。答疑点击继续才载入上下文。最近 5 个成功查询保存在浏览器本地。真实词条按 Markdown 小节排版，标题清晰时分栏或切换延伸内容；宽表格保留通栏。顶部可直达生词本。

- 朗读已升级到 edge-tts 7.4.3（旧版实测 403），web/static/speech.js 处理设备语音兜底、取消、变速和按播放进度高亮。

浏览器版四个模块都已接真实逻辑，进入迭代阶段。终端版（`edgetts.py` 等）仍在，
**迁移期间一个字都不改**；独立口语训练（原音回放、发音和韵律分析）按用户要求留待后续。

**已经是真的**

| 模块 | 内容 |
| --- | --- |
| 表达批改 | 三种场景，云端优先（可切本地优先），原句和最小修改对比，另列自然表达、为什么这么改 + 多轮追问（云端优先）、总结存档、真 TTS（含词级时间戳跟读）、就地看最近记录 |
| 单词 | 查词解析、追问、总结存生词本、星级、生词本 coverflow + 提拉展开 + 删除撤销 |
| 长难句 | 结构分析、追问、保留原句与主干的复习笔记、跨笔记找共性困难 |
| 英语答疑 | 多行混合提问、偏好、历史搜索、停止、编辑与重新回答（分支）、笔记。完整问答存于 SAVE_DIR/dialogs.sqlite3，摘要仍在原档案 |
| 档案 | 四类记录搜索与分类、折叠预览释义与要点、展开全文、左滑删除带撤销、随机回顾、语法习惯分析、最低熟练度词自测、长难句共性 |

新造句记录附加 record_id、minimal、scene、time，旧记录仍可直接读取。浏览器版写 JSON 先保存上一版 .bak，再原子替换；解析失败时拒绝覆盖。浏览器批改使用独立提示词，不再与终端版同步。

**语音转写已接真**（`web/stt.py`）：浏览器 `MediaRecorder` 录音 → multipart 上传
→ faster-whisper `large-v3-turbo`。几个要点：

- 模型**懒加载 + 常驻内存**，仅在用户打开语音并确认后后台加载，取消、启动和转写接口都不能自行下载。不能放模块顶层
  （CPU 上加载十几秒，会把启动拖死），也不能每次请求重载。
- **语言按输入框传**（`data-lang`）：造句/句子/查词框传 `en`，各处追问框和英语答疑传 `zh`。
  实测 whisper 其实会无视错误的语言强制（英文音频传 `zh` 照样输出英文），
  所以终端版写死 `language='zh'` 不算坏；但短句和单个词时按框分更稳。
- 录音格式让浏览器自己挑（Chrome 走 webm+opus，Safari 只有 mp4），
  见 `app.js:pickMime()`。停录时**必须先停 recorder 拿到数据再关音频流**，
  顺序反了会丢最后一段。
- 转写失败不要把原始异常和临时文件路径吐给用户，说人话，细节留服务端日志。
- **录音的三个状态都要有明确反馈**：录音中（麦克风呼吸 + 波形 + 字幕行提示
  「再点一次麦克风 → 结束并开始转写」，不说清楚用户会以为说完就完了）、
  转写中（麦克风转圈 + 字幕行标签变「转写中」带转圈，本地 whisper 要几秒）、
  完成（字幕行消失）。只把按钮文字换成「⋯」太弱。
- **改写完成后自动朗读地道版一次** —— 这是练口语的，"听到正确的说法"比看到更重要。
- **录音是追加不是替换**（`app.js:joinSpeech()`）：开录前先记住输入框已有内容，
  实时字幕和最终结果都接在它后面。一句没说完可以再录一次补，也能先打字再补说。
- **实时字幕用浏览器自带的 `SpeechRecognition`**，不用 whisper 做实时 ——
  实测 large-v3-turbo 在 CPU 上转写 7 秒音频要 4 秒，每秒重转整个缓冲区跟不上
  （终端版 `listen()` 就是这么做的，所以卡）。浏览器那个瞬时、零 CPU，
  代价是音频经 Google 服务器（用户已知情同意）。定稿仍用本地 whisper，更准且保留语法错误。
- **实时字幕必须显示在输入框外面**（`.live-cap` 独立一行，标着「实时·粗略」）。
  浏览器自带识别只能设一种语言，中英混着说必然出错；把不准的文字直接填进输入框，
  用户会误当成结果。输入框只放 whisper 的定稿。
- whisper 失败但实时字幕有内容时，保留字幕结果而不是清空 —— 别让用户白说一遍。

**「出题练一练」已接真**：`QUESTION_GEN` 出题 → `GRADE_ANSWER` 逐题批改
→ `PRACTICE_CONCLUSION` 打熟练度分并写回生词本。几个要点：

- **状态全在后端**（第几题、错几次、完整记录），模型只负责出题和判单题 ——
  跟终端版 `run_practice_session()` 同一个思路，不依赖模型记住上下文。
- **`answer_hint` 绝不发给前端。** 终端版没这个问题（答案在同一进程里），
  浏览器版发过去的话，用户在开发者工具就能看到答案。判题必须留在后端。
- `correct` / `close` 都算过；`wrong` 允许重试，错满 3 次才给答案要点并放行。
- 批改抽风时返回 `retry` 让用户重答，不判死也不卡住流程。
- 熟练度写回用 `store.set_proficiency()` 而不是 `save_path.update_word_proficiency`
  —— 后者按 `word` 精确匹配（大小写敏感），跟别处不分大小写的匹配不一致，
  大小写不同时会静默写不进去。
- 判越界要看 `i < len(questions)` 而不是只看 `questions` 非空 ——
  答完最后一题后 `questions` 还在但 `i` 已越界，直接取会 IndexError 返回空响应。

**划词与追问**

划选词组或句子后可点解释、朗读、引用、保存。解释走 POST /api/lookup，保存不覆盖已有笔记。单词可进入造句、辨析、场景或带上下文转答疑。剑桥网页独立保留，释义来自模型。长难句加强主干、从句和反例。浏览器各页的追问按 page 隔离。

**打包已经跑通（浏览器版）**

```bash
./build_web.sh          # 出 dist/SpeakNatural/
./build_web.sh --app    # 顺便写进 SpeakNaturalLauncher.app（只有 macOS 有意义）
```

**打包参数的唯一事实来源是 `build_web.py`**，别在别处再抄一份：`build_web.sh` 只是
拿 venv 的 python 去调它，CI 也是调它。写成 .py 是因为 Windows 跑不了 shell 脚本，
而那串 `--collect-all` 抄成两份迟早对不上。

入口换成了 `run_web.py`。macOS 上打包会顺带生成 **`dist/SpeakNatural.app`** ——
用户要的是能双击的东西，不是一个文件夹，CI 的 DMG 内也是它。

**两个 .app 壳，别搞混**：`dist/SpeakNatural.app` 是 `build_web.py:make_bundle()`
现生成的（Info.plist + MacOS 主程序及 Frameworks 运行库链接），CI 和本机出的包因此一致；
仓库根目录那个 `SpeakNaturalLauncher.app` 是你手工 osacompile 的 AppleScript applet，
被 `*.app` gitignore 挡着进不了 CI，现在只有 `--app` 参数会往里写，留着备用。

安装版直接打开独立窗口，不打开终端或托盘。Mac 的 Info.plist 必须保留麦克风用途说明。Windows 快捷方式和安装后启动统一用 pythonw.exe。打包前按 requirements-web.txt 安装依赖。无界面检查不能替代真实窗口的关闭测试。

之前预见的几个坑，各自是这么处理的：

| 坑 | 处理 |
| --- | --- |
| 静态文件路径 | 新增 `web/bundle.py:resource()`，frozen 时走 `sys._MEIPASS`；`web/static` 由 `--add-data` 打进包。以后再有随包文件也走它，别写 `Path(__file__).parent` |
| whisper 模型 | **不随包**（随包要 1.8G，zip 逼近 GitHub Release 的 2G 上限）。`stt.py` 把状态拆成 下载中 / 加载中 / 失败，`/api/env` 带百分比（按 HF 缓存 blobs 的字节数算），前端顶部 `#sysbar` 显示进度条 |
| ollama | `/api/env` 返回 `local_model`，没装时 `#sysbar` 提示「改写会走云端（需要联网）」，可以点 × 关掉 |
| 端口占用 | `run_web.py:pick_port()` 从 8765 起往后顺延 20 个，全占用就让系统随便给一个；`SPEAKNATURAL_PORT` 可以改起点 |
| 入口 | 必须 `from web.server import app` 真 import 再传给 uvicorn —— 字符串形式 `'web.server:app'` pyinstaller 静态分析看不见，打出来的包一启动就 ModuleNotFoundError |
| 依赖收集 | 见 `build_web.sh` 里的 `--collect-all` 清单（faster_whisper / ctranslate2 / onnxruntime / huggingface_hub / uvicorn / fastapi / edge_tts / ollama）和上面的注释 |

**CI 出包**（`.github/workflows/build.yml`）

手动触发、推到 master、或推 `v` 开头的 tag（最后一种顺便建 Release）。v2 矩阵生成 macOS ARM64 DMG 与 Windows x64 EXE，再到 Windows 11 ARM64 安装相同 EXE。

（push 到 master 也触发是调试期临时开的，稳定后把 workflow 里 `branches: [master]`
那两行删掉，省得每次 push 都空跑。）

几个要点：

- **所有涉及 Windows 的地方都要当心编码**。Windows 的 Python 默认按系统代码页
  读写文件和输出，这个项目从注释到提示全是中文 —— 第一次 CI 就是挂在
  `print('已生成…')` 上。workflow 里全局开了 `PYTHONUTF8`，而**打包后的 exe
  读不到环境变量**，所以 `run_web.py` 进程自己把 stdout/stderr 重配成 UTF-8。

- **`API_KEY.py` 没进 git，但 `review.py` 顶层 import 它**，所以 CI 要现造一个。
  默认写占位串 —— 发出去的包里没有真 key。占位串**不能是空字符串**，
  OpenAI 客户端见到空 key 会在构造时直接抛异常，包就起不来了。
- Mac DMG 使用 `ditto` 按原权限和符号链接复制，再用 `hdiutil verify` 校验。
- `requirements-web.txt` 现在是**完整**的运行时依赖清单（CI 只装这一份），
  加了新的第三方 import 记得同步进去。

**打包相关还没解决的：**

- **本地普通开发打包时 `API_KEY.py` 会被编进包里**（`review.py` 顶层 import 它）。终端版一直如此，
  但分发出去等于把 groq / cerebras / cloudflare 的 key 一起给了拿到包的人。
  真要公开发布，得改成让用户自己填 key 或走自己的中转，那时候要碰 `review.py`。
- 没做代码签名和公证，别人下载后首次打开得右键→打开。
- 首次启用语音并确认后才联网下载模型；离线用户其它功能都能用，只有录音不行（界面已说明）。
- **Intel Mac 做不了**，不是偷懒：`faster-whisper` 硬依赖 `onnxruntime>=1.14`，
  而 onnxruntime 最后一个 macOS x86_64 轮子是 2021 年的 1.9.0。要支持 Intel Mac
  只能放弃本地语音识别，或者自己编译 onnxruntime。
- CI 用 macos-15 和 windows-2025 打包并启动检查，windows-11-arm 解压同一份 x64 包做兼容检查。启动检查不覆盖实际录音、模型推理与设备性能。CI 只写密钥占位值。

## 怎么跑

```bash
venv/bin/python edgetts.py    # 终端版
venv/bin/python run_web.py    # 浏览器版，自动开 127.0.0.1:8765
./build_web.sh                # 打包浏览器版，加 --app 写进 .app
```

**8765 是我（用户）的端口。** 你验证用的预览服务走 8766（`.Codex/launch.json` 里配好了），
不要占用 8765，否则我跑 `run_web.py` 会撞上 "address already in use"。
要验证打包产物就 `SPEAKNATURAL_PORT=8790 ./dist/SpeakNatural/SpeakNatural`，
再带上 `BROWSER=true` 免得它往我屏幕上弹标签页。

**改完代码我这边要做什么，不一样，容易搞混：**

| 改了什么 | 我要做什么 |
| --- | --- |
| `web/static/*`（前端） | 刷新页面即可（静态文件已设 `no-store`，不会拿到缓存的旧版） |
| `web/*.py`（后端） | **必须 Ctrl+C 重启** `run_web.py`，它没开热重载 |

告诉我改了哪边，别让我自己猜 —— "界面是新的、行为是旧的"这种组合最难排查。

**按钮都要有 `data-tip` 悬停说明。** 新用户看不懂"总结""追问"这些按钮到底做什么。
提示走事件委托（`app.js` 里的 `mouseover` 监听），所以卡片、折叠线索这些
动态插入的按钮也会自动生效，不用额外绑定。

浏览器版回归测试用 `venv/bin/python -m unittest web.test_learning web.test_release`。没有 lint，交互仍需用浏览器验证。
打包命令见仓库里的 `notes` 文件（`SpeakNatural.spec` 是生成物，已 gitignore，别依赖它）。

## 协作方式

**先出方案，再动手。** 我在问问题或描述想法时，不要直接改代码——先说动哪几个文件、每处改什么、
有什么风险，等我说"可以/开始"。

- 「怎么…」「能不能…」「你觉得…」→ 只出方案
- 「改吧」「开始」「按这个来」「修一下」→ 可以动手
- 只读操作（看代码、跑起来验证、git log）→ 随时做，不用问

方案要短。有需要我拍板的分叉就直接问，别自己挑一个默默做了。

**每做完一块，回头更新上面的「现在的状态」节。** 那节是新会话唯一的进度来源 ——
哪些模块接真了、哪些还是 MOCK、下一步做什么，都写在那儿。不要另建 ROADMAP / PROGRESS
之类的文件：AGENTS.md 每个会话自动读，别的文件不会，最后必然两份都半新半旧。

**我在学 vibe coding，该用工具时提醒我。** 某个环节用 plan mode / subagent / skill / hooks /
`/code-review` 会更合适时，先说一句「这里可以用 X」，解释它是什么、为什么合适，
再加一句「不用也行，区别是……」让我判断。不要默默用掉，也不要因为我没提就默默不用。

## 硬规则

**1. 不修改、不删除任何现有 .py 文件**

`edgetts.py`、`review.py`、`save_path.py`、`groq_tts.py`、`ollama_setup.py`、
`check_update.py`、`updater.py` —— 一行都不要动。浏览器版的代码全部放在 `web/` 里。
需要复用就 import，需要不同的函数签名就在 `web/` 里新写一份。

**2. 永远不要 `import edgetts`**

它顶层有阻塞性副作用：68 行 `ensure_ollama_ready()`、770 行加载 Whisper 模型、
779 行 `while True` 主循环。import 它等于启动整个终端程序。

`review.py` 和 `save_path.py` 可以安全 import——顶层只有常量和 client 构造。

**3. `API_KEY.py` 是密钥文件**

`GROQ_API_KEY` / `CEREBRAS_API_KEY` / `CLOUDFLARE_API_KEY` / `CLOUDFLARE_ACCOUNT_ID`。
已 gitignore 且从未进过 git 历史。不要 commit、不要打印、不要写进日志或报错信息。

**4. 用户数据在仓库外，改格式要考虑存量**

`SAVE_DIR` = macOS `~/Library/Application Support/OralEnglish`（Win 是 `%APPDATA%`，
Linux 是 `~/.config`）。里面是 `Oral_English_Exercise.json`（造句记录）、`chat_summaries.md`、
`parse_summaries.md`、`words_summaries.json`、`version.json`。

老用户手里有存量数据。改结构要参考 `save_path.py:migrate_clean_invalid_records()`
那种「一次性迁移 + flag 文件」的做法，别假设都是新格式。

**5. 不要 commit `venv/`、`dist/`、`build/`、`.DS_Store`**

## 代码地图

**终端版（只读）**

| 文件 | 职责 |
| --- | --- |
| `edgetts.py` | 主入口，模块级 `while True`。四个模式：改句 / `chat_mode` / `word_usage_mode` / `parse_sentence_mode`。TTS 播放、录音、键盘监听也在这 |
| `review.py` | 系统 prompt（大写常量）+ 云端多供应商轮询 + 本地 ollama 调用 + 复习/出题/批改 |
| `save_path.py` | 用户数据路径与读写，所有落盘的唯一出口 |
| `groq_tts.py` | Groq TTS 合成；`listen()` 用 faster-whisper 录音转文字 |
| `ollama_setup.py` | 确保本地 ollama 就绪，返回 `MODEL_NAME` |
| `check_update.py` / `updater.py` | 从 GitHub Release 自更新，只在打包后生效 |
| `cloud_models_availiability.py` | 额度 header 的调试脚本，主流程不依赖 |
| `NOTFORNOWgrop_stt.py`、`test.py` | 停用的实验代码，不要当参考 |

**浏览器版（在写）**

| 文件 | 职责 |
| --- | --- |
| `run_web.py` | 入口，起 uvicorn + 自动开浏览器 |
| `web/server.py` | FastAPI 路由、按页面隔离的追问上下文 |
| `web/dialogs.py`、`web/static/dialogs.js` | 完整答疑记录和会话交互 |
| `web/static/review.js` | 历史随机回顾、档案检索与诊断、自测入口 |
| `web/static/speech.js` | 朗读与高亮、设备语音兜底 |
| `web/static/app.js` | 视图切换、流式消费、词级 LCS diff、录音波形、选词浮层 |
| `web/static/style.css` | 设计 token 全在顶部 `:root`，改配色只动那一块 |
| `web/static/index.html` | 单页，五个 `<section class="view">` |

## 页面层级规范（所有模块统一，新模块直接套）

**主区 = 输入 + 当前结果**，最大最亮，占视觉中心：

- `.hero` 包住输入区，`.hero-label` 是上方的小标签（「查一个词」这种）
- `.hero .field input` 高 54px、字号 17px；`.hero-btn` 是加大的主按钮

**次级板块 = 生词本 / 档案这类附属功能**，放主区下方，视觉上退后一层：

- `.section` 底色用 `--sunken`（`#121215`，比页面底色 `#16161a` 更暗）
- `.section-head` 是真正的板块标题（`.section-title` + `.section-count` + 折叠箭头），
  不要用小号灰字的链接充当标题
- `.section-body` 有横向裁切，里面的轮播侧卡会「从板块边缘探出来」而不是溢出
- 板块里的卡片要用更亮的面（`--surface`）才浮得起来

**列表要做成卡片轮播时，套 `app.js:mountCoverflow()`，不要重写。**
生词本和练习记录都用它。卡片绝对定位，按「离中心的距离」算 scale / opacity / zIndex，
中间锐利、两侧缩小压后并往边缘溢出（`scroll-snap` 做不到这种重叠 ——
吸附要求卡片占住布局宽度）。调用方只提供 `tile(item)` 返回卡片 HTML 和
`onAction(act, item, slide, btn)` 处理 `[data-act]` 按钮。

几个容易漏的点：容器高度要跟着当前卡片走，提拉展开详情后重新量（`fitHeight()`，
`max-height` 过渡期间要量两次）；键盘方向键由一个全局监听 + `activeDeck` 指针统一处理，
关闭轮播时**必须把 `activeDeck` 置空**，否则两个轮播会互相抢键。

**卡片正面必须用 `plainText()` 剥掉 markdown 标记。** 笔记正文都是 markdown，
直接 `esc()` 会把 `**` `#` 原样露给用户；渲染成 HTML 又不适合只放一两行的正面。
标题用 `noteTitle()`（跳过「【原句】」这类纯格式标记行），摘要用 `noteGloss()`
（跳过已经当标题用掉的那句，否则同一句话在卡片上出现两遍）。

**折叠线索的标题要带序号**（`.round-num`）—— 收起之后能一眼看出聊到第几轮。

**手势**：不要用拖拽翻页 —— 拖一点点就劫持了点击，卡片点不开，
触控鼠标尤其难用。用横向滚轮（`wheel` 的 `deltaX`），
触控板双指横滑和 Magic Mouse 横扫都是原生手势，且跟点击零冲突。

**不要试图划分「一次手势」** —— wheel 事件流里没有可靠的手势边界。两种错法都踩过：

- 固定冷却（260ms）：惯性尾巴在冷却后又攒够阈值，一次手势飞过好几张
- 靠事件间隔判断手势结束（140ms 无新事件才解锁）：触控板和 Magic Mouse
  松手后会**持续发惯性事件**，那个间隔根本等不到，锁一直不放，
  必须把鼠标移出容器才能再滑

**正确做法：像原生滚动那样按位移连续响应**，惯性自然成为滚动的一部分。
把累积的 `deltaX` 换算成小数位置实时摆位，输入停 90ms 后吸附到最近一张。
每张的像素门槛需要实测标定（当前 220px，见 `PX_PER_CARD` 处的注释）；
单个事件的贡献要设上限，某些设备会偶发几百 px 的巨大 delta。

**按钮点完要 `blur()`**：留着焦点的话，用户之后按方向键时 Chrome 会给那个
焦点元素画上 focus-visible 框，看起来像"某个标题被莫名选中了"。
另外给标题和导航条加 `user-select: none`，连点时不会选中文字。

## 写新代码的约定

**智能模式使用「云端优先 + 本地兜底」。用户明确选择的模型策略优先，严格模式禁止跨端。** 云端在 groq → cloudflare 之间轮询换模型，
全失败才回落到本地 ollama，本地也失败要给用户一句明确的失败提示，不能静默返回空。
不要直接裸调 `OpenAI` client。

终端版的实现是 `review.py:call_cloud_with_fallback()`（返回完整字符串）。
浏览器版要流式，**在 `web/` 里另写一份生成器版本**，不要去改老函数——它有 17 个调用点，
且中途失败重试的语义改成生成器后会出错（已 yield 的内容收不回来，会出现半句 A + 整句 B）。

**prompt 放哪**：`review.py` 里已有的直接 import 复用。新加的写进 `web/prompts.py`，
命名跟着现有的来（`XXX_SYSTEM_PROMPT`）。

**一次性任务的 prompt 拿去做多轮对话，一定要加追问约束。**
终端版的 prompt（`CORRECTION_SYSTEM_PROMPT` 等）都写死了输出结构，
多轮时每轮都生效，模型会把第一轮那套格式反复重跑而不是回答追问，
越往后越像上一轮的复制品。做法见 `web/prompts.py:FOLLOWUP_GUARD`：
约束只拼进**发给模型的那一份** messages，存进 thread 的仍是用户原话 ——
否则约束会污染后续上下文，"总结存档"也会把这段指令当成用户说的话。

浏览器版的批改要求双版本结构化结果，使用 `web/prompts.py` 独立提示词。切勿 import edgetts。

**前后端接口**：流式接口返回 NDJSON，每行一个 JSON（`{"delta": "..."}`），
前端用 `fetch` + `ReadableStream` 逐行消费（见 `app.js:stream()`）。不是 SSE。

**改 HTML 删元素时，务必回头搜 `app.js` 里对应的 `$('#id')`。**
`app.js` 是顶层脚本，`$('#不存在的id').addEventListener(...)` 会抛错并让**整个脚本
从那一行起全部停止执行**，后面所有事件绑定都失效。而且函数声明会提升，
控制台里 `typeof someFn` 仍是 `'function'`，看起来一切正常，极难排查。
一条命令扫出所有悬空引用：

```bash
python3 -c "
import re;from pathlib import Path
js=Path('web/static/app.js').read_text();html=Path('web/static/index.html').read_text()
ids=set(re.findall(r'id=\"([^\"]+)\"',html))
used={m.group(1) for m in re.finditer(r'\\$\\$?\(\s*[\'\"]#([A-Za-z0-9_-]+)',js)}
print(sorted(used-ids))"
```

## git

直接提交到 `master`，暂时不走 PR ——当前所有改动都是纯新增，没有任何现有代码 import `web/`，
搞不坏终端版。等到真要动老代码时再说。

**按主题分开提交**，别一个 commit 塞所有东西。`git log` 要能看懂每次改了什么。
