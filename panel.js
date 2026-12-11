'use strict';

const UE = require('ue');
const { minimumInterval } = require('./clock');
const { expressionGroups } = require('./expression-catalog');
const { getCutsceneClips, getCutsceneFaceClips, getFullCutscenes, getCutsceneTravelMaps, inspectCutsceneFace, cutsceneGroup,
    cutsceneFaceGroup, seq134Path } = require('./cutscene-playback');
const text = value => UE.KismetTextLibrary.Conv_StringToText(value);
const minimumWidth = 560;
const minimumHeight = 230;

function margin(left, top, right, bottom) {
    const value = new UE.Margin();
    value.Left = left;
    value.Top = top;
    value.Right = right;
    value.Bottom = bottom;
    return value;
}

function slateColor(red, green, blue, alpha) {
    const color = new UE.LinearColor();
    color.R = red;
    color.G = green;
    color.B = blue;
    color.A = alpha;
    const slate = new UE.SlateColor();
    slate.SpecifiedColor = color;
    slate.ColorUseRule = UE.ESlateColorStylingMode.UseColor_Specified;
    return slate;
}

function styleDropdown(widget) {
    function brush(tint) {
        const value = new UE.SlateBrush();
        value.DrawAs = UE.ESlateBrushDrawType.Image;
        value.TintColor = tint;
        return value;
    }

    const ink = slateColor(0.05, 0.07, 0.10, 1);
    const white = brush(slateColor(1, 1, 1, 0.92));
    const hovered = brush(slateColor(0.88, 0.94, 1, 0.94));
    const selected = brush(slateColor(0.75, 0.85, 0.98, 0.96));
    const clear = new UE.SlateBrush();
    clear.DrawAs = UE.ESlateBrushDrawType.NoDrawType;

    const style = widget.WidgetStyle;
    const combo = style.ComboButtonStyle;
    const button = combo.ButtonStyle;
    button.Normal = white;
    button.Hovered = hovered;
    button.Pressed = selected;
    button.NormalForeground = ink;
    button.HoveredForeground = ink;
    button.PressedForeground = ink;
    combo.ButtonStyle = button;
    combo.MenuBorderBrush = white;
    const arrow = combo.DownArrowImage;
    arrow.TintColor = ink;
    combo.DownArrowImage = arrow;
    style.ComboButtonStyle = combo;
    widget.WidgetStyle = style;

    const row = widget.ItemStyle;
    row.bUseParentRowBrush = false;
    row.EvenRowBackgroundBrush = clear;
    row.OddRowBackgroundBrush = clear;
    row.EvenRowBackgroundHoveredBrush = hovered;
    row.OddRowBackgroundHoveredBrush = hovered;
    row.ActiveBrush = selected;
    row.ActiveHoveredBrush = selected;
    row.InactiveBrush = selected;
    row.InactiveHoveredBrush = selected;
    row.TextColor = ink;
    row.SelectedTextColor = ink;
    widget.ItemStyle = row;
    widget.ForegroundColor = ink;
}

function createDropdown(game, log) {
    const widget = new UE.ComboBoxString(game);
    try {
        styleDropdown(widget);
        return widget;
    } catch (error) {
        log(`dropdown style unavailable: ${error}`);
        return new UE.ComboBoxString(game);
    }
}

exports.createIntervalPanel = function createIntervalPanel(getIntervalMs, applyInterval, getExpressions, playExpression, stopExpression, isValid, log, gaze, avatarLod, sceneLod, refreshMonsters) {
    let panel;
    let lastSelection = '';
    let lastHighDetailSelection = '';
    let lastFullCutsceneSelection = '';
    const preferredCutsceneMaps = new Map();
    let lastCutscenePath;
    let lastGroup = '全部角色';
    let voicedOnly = false;
    let bounds = { x: 36, y: 86, width: 620, height: 688 };

    function close() {
        if (!panel) return;
        const { viewport, root, controller, previousCursor, bindings } = panel;
        panel = undefined;
        try {
            for (const [widget, event, callback] of bindings) {
                if (isValid(widget)) widget[event].Remove(callback);
            }
        } finally {
            try {
                if (isValid(viewport) && isValid(root)) viewport.RemoveWidget(root);
            } finally {
                if (isValid(controller)) {
                    controller.bShowMouseCursor = previousCursor;
                    UE.WidgetBlueprintLibrary.SetInputMode_GameOnly(controller, true);
                }
            }
        }
    }

    function open(game, controller) {
        if (panel) return;
        const viewport = UE.SubsystemBlueprintLibrary.GetEngineSubsystem(UE.GameViewportSubsystem.StaticClass());
        if (!isValid(viewport)) throw new Error('找不到游戏视口');
        const root = new UE.Border(game);
        const background = new UE.LinearColor();
        background.R = 0.018;
        background.G = 0.026;
        background.B = 0.040;
        background.A = 0.96;
        root.SetBrushColor(background);
        root.SetPadding(margin(0, 0, 0, 0));
        const overlay = new UE.Overlay(game);
        const column = new UE.VerticalBox(game);
        root.AddChild(overlay);
        const content = overlay.AddChildToOverlay(column);
        content.SetHorizontalAlignment(UE.EHorizontalAlignment.HAlign_Fill);
        content.SetVerticalAlignment(UE.EVerticalAlignment.VAlign_Fill);
        content.SetPadding(margin(16, 12, 16, 23));

        function label(value) {
            const widget = new UE.TextBlock(game);
            widget.SetText(text(value));
            widget.SetVisibility(UE.ESlateVisibility.HitTestInvisible);
            return widget;
        }

        const addRow = (container, child, spacing = 6) => container.AddChildToVerticalBox(child).SetPadding(margin(0, 0, 0, spacing));
        const row = (child, spacing) => addRow(column, child, spacing);
        const bindings = [];
        function bind(widget, event, callback) {
            widget[event].Add(callback);
            bindings.push([widget, event, callback]);
        }

        function bindDrag(handle, resizing) {
            handle.IsFocusable = false;
            handle.SetClickMethod(UE.EButtonClickMethod.DownAndUp);
            handle.SetTouchMethod(UE.EButtonTouchMethod.DownAndUp);
            bind(handle, 'OnPressed', () => {
                if (!panel) return;
                const pointer = UE.WidgetLayoutLibrary.GetMousePositionOnViewport(game);
                panel.drag = { handle, resizing, x: pointer.X, y: pointer.Y, initial: bounds };
            });
            bind(handle, 'OnReleased', () => {
                if (panel?.drag?.handle !== handle) return;
                try { updateDrag(); }
                finally { panel.drag = undefined; }
            });
        }

        const title = new UE.Button(game);
        const titleLabel = label('眨眼 Mod');
        const titleInk = new UE.SlateColor();
        const titleColor = new UE.LinearColor();
        titleColor.R = 0.05;
        titleColor.G = 0.09;
        titleColor.B = 0.14;
        titleColor.A = 1;
        titleInk.SpecifiedColor = titleColor;
        titleLabel.SetColorAndOpacity(titleInk);
        title.AddChild(titleLabel);
        const header = new UE.HorizontalBox(game);
        const titleSlot = header.AddChildToHorizontalBox(title);
        const fill = new UE.SlateChildSize();
        fill.SizeRule = UE.ESlateSizeRule.Fill;
        fill.Value = 1;
        titleSlot.SetSize(fill);
        titleSlot.SetPadding(margin(0, 0, 8, 0));
        row(header, 10);
        bindDrag(title, false);

        const tabBar = new UE.WrapBox(game);
        tabBar.SetHorizontalAlignment(UE.EHorizontalAlignment.HAlign_Left);
        const tabSpacing = new UE.Vector2D();
        tabSpacing.X = 8;
        tabSpacing.Y = 6;
        tabBar.SetInnerSlotPadding(tabSpacing);
        row(tabBar, 8);
        const playbackClock = label('');
        playbackClock.SetColorAndOpacity(slateColor(0.52, 0.82, 1, 1));
        playbackClock.SetVisibility(UE.ESlateVisibility.Collapsed);
        row(playbackClock, 8);
        const pages = new UE.WidgetSwitcher(game);
        column.AddChildToVerticalBox(pages).SetSize(fill);
        const activeTint = slateColor(0.58, 0.81, 1, 1).SpecifiedColor;
        const inactiveTint = slateColor(0.77, 0.80, 0.84, 1).SpecifiedColor;
        const tabs = ['完整过场', '眨眼眼珠', '表情台词', '主角 LOD', '场景 LOD', '刷新怪物'].map((caption, index) => {
            const scroll = new UE.ScrollBox(game);
            const column = new UE.VerticalBox(game);
            scroll.AddChild(column);
            pages.AddChild(scroll);
            return { column, control: button(caption, () => selectTab(index), tabBar) };
        });
        const [fullCutsceneTab, eyeTab, expressionTab, lodTab, sceneLodTab, refreshMonsterTab] = tabs;
        function selectTab(index) {
            pages.SetActiveWidgetIndex(index);
            tabs.forEach(({ control }, tab) => control.SetBackgroundColor(tab === index ? activeTint : inactiveTint));
            if (tabs[index] === lodTab) refreshLodSafely();
            if (tabs[index] === sceneLodTab) {
                refreshSceneLod();
                refreshSceneTarget();
            }
        }
        selectTab(0);

        const grip = new UE.Button(game);
        grip.SetCursor(UE.EMouseCursor.ResizeSouthEast);
        grip.SetToolTipText(text('拖动调整面板大小'));
        const gripLabel = label('◢');
        gripLabel.SetColorAndOpacity(titleInk);
        grip.AddChild(gripLabel);
        const corner = overlay.AddChildToOverlay(grip);
        corner.SetHorizontalAlignment(UE.EHorizontalAlignment.HAlign_Right);
        corner.SetVerticalAlignment(UE.EVerticalAlignment.VAlign_Bottom);
        bindDrag(grip, true);
        function section(container, title) {
            const border = new UE.Border(game);
            border.SetBrushColor(slateColor(0.08, 0.11, 0.15, 0.97).SpecifiedColor);
            border.SetPadding(margin(12, 9, 12, 6));
            const contents = new UE.VerticalBox(game);
            border.AddChild(contents);
            addRow(container, border, 10);
            const heading = label(title);
            heading.SetColorAndOpacity(slateColor(0.52, 0.82, 1, 1));
            addRow(contents, heading, 8);
            return (child, spacing) => addRow(contents, child, spacing);
        }

        const lodRow = section(lodTab.column, '主角模型细节');
        const lodPicker = createDropdown(game, log);
        lodPicker.SetToolTipText(text('LOD 0 细节最高，数字越大细节越少'));
        const automatic = '自动（游戏默认）';
        const headOnly = new UE.CheckBox(game);
        headOnly.AddChild(label('仅调整头部'));
        const lodStatus = label('');
        lodStatus.SetAutoWrapText(true);
        lodRow(lodPicker);
        lodRow(headOnly);
        lodRow(lodStatus);
        let lodOptionsKey;
        let lodMessage;
        let refreshingLod = false;
        let nextLodRefresh = 0;
        function refreshLod() {
            const state = avatarLod.read();
            const selected = state.requested === undefined ? automatic : `LOD ${state.requested}`;
            const optionsKey = `${state.max}:${state.requested > state.max ? state.requested : ''}`;
            refreshingLod = true;
            try {
                if (lodOptionsKey !== optionsKey) {
                    lodPicker.ClearOptions();
                    lodPicker.AddOption(automatic);
                    for (let lod = 0; lod <= state.max; lod++) lodPicker.AddOption(`LOD ${lod}`);
                    if (state.requested > state.max) lodPicker.AddOption(selected);
                    lodOptionsKey = optionsKey;
                }
                if (lodPicker.GetSelectedOption() !== selected) lodPicker.SetSelectedOption(selected);
                if (headOnly.IsChecked() !== state.headOnly) headOnly.SetIsChecked(state.headOnly);
            } finally { refreshingLod = false; }
            lodPicker.SetIsEnabled(state.max >= 0 || state.requested !== undefined);
            const head = Number.isInteger(state.head) ? `LOD ${state.head}` : '未读取';
            const body = Number.isInteger(state.body) ? `LOD ${state.body}` : '未读取';
            const waiting = state.requested !== undefined && !state.applied ? ' · 等待主角网格' : '';
            const message = `头部 ${head} · 身体 ${body}${waiting}`;
            if (lodMessage !== message) lodStatus.SetText(text(message));
            lodMessage = message;
        }
        function applyLod(level, onlyHead) {
            try {
                avatarLod.set(level, onlyHead);
                refreshLodSafely();
            } catch (error) {
                refreshLodSafely();
                lodStatus.SetText(text(error.message || String(error)));
                lodMessage = undefined;
                log(`avatar LOD panel: ${error}`);
            }
        }
        function refreshLodSafely() {
            try { refreshLod(); }
            catch (error) {
                const message = String(error);
                if (lodMessage !== message) {
                    lodStatus.SetText(text('暂时无法读取主角 LOD'));
                    log(`avatar LOD status: ${message}`);
                    lodMessage = message;
                }
            }
        }
        bind(lodPicker, 'OnSelectionChanged', value => {
            if (refreshingLod || !value) return;
            applyLod(value === automatic ? undefined : Number(value.slice(4)), headOnly.IsChecked());
        });
        bind(headOnly, 'OnCheckStateChanged', checked => {
            if (refreshingLod) return;
            const { requested, max } = avatarLod.read(checked);
            applyLod(requested === undefined || max < 0 ? undefined : Math.min(requested, max), checked);
        });

        const sceneRow = section(sceneLodTab.column, '场景细节');
        const sceneHint = label('相对于游戏当前设置。提高细节可能降低帧率。');
        sceneHint.SetAutoWrapText(true);
        sceneRow(sceneHint);
        const targetLabel = label('');
        targetLabel.SetAutoWrapText(true);
        sceneRow(targetLabel);
        const targetPicker = createDropdown(game, log);
        targetPicker.SetToolTipText(text('对准静态模型，可单独选择强制档位'));
        sceneRow(targetPicker);
        const targetAuto = '恢复此模型默认 LOD';
        let target;
        let targetStatus;
        let updatingTarget = false;
        function refreshSceneTarget() {
            if (targetPicker.IsOpen?.()) return;
            const previous = target;
            let message;
            try {
                target = sceneLod.probe();
                if (!target) message = '屏幕中心未命中场景模型';
                else if (!Number.isInteger(target.count)) message = `屏幕中心：${target.name} · LOD 不可读`;
                else {
                    const detail = target.forced > 0 ? `强制 LOD ${target.forced - 1}` : '自动（实际渲染档位不可读）';
                    message = `${target.name} · ${detail} · 资源有 ${target.count} 档`;
                }
            } catch (error) {
                target = undefined;
                message = '暂时无法检测准星下的模型';
                if (targetStatus !== message) log(`scene LOD target: ${error}`);
            }
            if (targetStatus !== message) targetLabel.SetText(text(message));
            targetStatus = message;
            const canForce = Number.isInteger(target?.count) && target.count > 0 && Number.isInteger(target.forced);
            targetPicker.SetIsEnabled(canForce);
            if (!canForce) return;
            updatingTarget = true;
            try {
                if (previous?.component !== target.component || previous.count !== target.count) {
                    targetPicker.ClearOptions();
                    targetPicker.AddOption(targetAuto);
                    for (let i = 0; i < target.count; i++) targetPicker.AddOption(`强制 LOD ${i}`);
                }
                const selected = target.forced > 0 && target.forced <= target.count
                    ? `强制 LOD ${target.forced - 1}` : targetAuto;
                if (targetPicker.GetSelectedOption() !== selected) targetPicker.SetSelectedOption(selected);
            } finally { updatingTarget = false; }
        }
        bind(targetPicker, 'OnSelectionChanged', selection => {
            if (updatingTarget || !selection) return;
            try {
                sceneLod.forceMesh(target, selection === targetAuto ? undefined : Number(selection.split(' ').at(-1)));
                refreshSceneTarget();
            } catch (error) {
                refreshSceneTarget();
                targetLabel.SetText(text(error.message || String(error)));
                targetStatus = undefined;
                log(`scene LOD target: ${error}`);
            }
        });
        const sceneOptions = new Map([[automatic, undefined]]);
        for (const factor of sceneLod.factors) sceneOptions.set(`${factor * 100}% 细节`, factor);
        let updatingSceneLod = false;
        const sceneControls = sceneLod.channels.map(channel => {
            sceneRow(label(channel.name));
            const picker = createDropdown(game, log);
            for (const option of sceneOptions.keys()) picker.AddOption(option);
            sceneRow(picker);
            const feedback = label('');
            feedback.SetAutoWrapText(true);
            sceneRow(feedback);
            bind(picker, 'OnSelectionChanged', selection => {
                if (updatingSceneLod || !sceneOptions.has(selection)) return;
                try {
                    sceneLod.set(channel, sceneOptions.get(selection));
                    refreshSceneLod();
                } catch (error) {
                    refreshSceneLod();
                    feedback.SetText(text(error.message || String(error)));
                    log(`scene LOD panel: ${error}`);
                }
            });
            return { picker, feedback, channel };
        });
        function refreshSceneLod() {
            updatingSceneLod = true;
            try {
                for (const { picker, feedback, channel } of sceneControls) {
                    try {
                        const { value, factor } = sceneLod.read(channel);
                        const selected = factor === undefined ? automatic : `${factor * 100}% 细节`;
                        if (picker.GetSelectedOption() !== selected) picker.SetSelectedOption(selected);
                        picker.SetIsEnabled(value !== undefined);
                        feedback.SetText(text(value === undefined ? '当前游戏未提供此设置' : `当前引擎值 ${Number(value.toFixed(3))}`));
                    } catch (error) {
                        picker.SetIsEnabled(false);
                        feedback.SetText(text('暂时无法读取此设置'));
                        log(`scene LOD status: ${error}`);
                    }
                }
            } finally { updatingSceneLod = false; }
        }

        const eyeRow = section(eyeTab.column, '眨眼与面向镜头');
        eyeRow(label('眨眼间隔（秒）'));
        const field = new UE.EditableTextBox(game);
        field.SelectAllTextWhenFocused = true;
        field.SetText(text(String(getIntervalMs() / 1000)));
        eyeRow(field);
        const eyeFeedback = label(`至少 ${minimumInterval / 1000} 秒，仅当前游戏会话生效`);
        eyeFeedback.SetAutoWrapText(true);
        const actions = new UE.HorizontalBox(game);
        eyeRow(actions);

        function button(caption, action, container, feedback) {
            const widget = new UE.Button(game);
            const captionWidget = label(caption);
            captionWidget.SetColorAndOpacity(titleInk);
            widget.AddChild(captionWidget);
            const callback = () => {
                try { action(); }
                catch (error) {
                    if (feedback && isValid(feedback)) feedback.SetText(text(String(error.message || error)));
                    log(`interval panel: ${error}`);
                }
            };
            bind(widget, 'OnClicked', callback);
            if (typeof container.AddChildToWrapBox === 'function') {
                container.AddChildToWrapBox(widget).SetPadding(margin(0, 0, 0, 0));
            } else {
                container.AddChildToHorizontalBox(widget).SetPadding(margin(0, 0, 8, 0));
            }
            return widget;
        }

        button('应用', () => {
            const input = UE.KismetTextLibrary.Conv_TextToString(field.GetText()).trim();
            const seconds = /^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(input) ? Number(input) : NaN;
            applyInterval(Math.round(seconds * 1000));
            field.SetText(text(String(getIntervalMs() / 1000)));
            eyeFeedback.SetText(text(`已应用，每 ${getIntervalMs() / 1000} 秒眨眼一次`));
        }, actions, eyeFeedback);
        button('关闭', close, header);

        const monsterRow = section(refreshMonsterTab.column, '当前地图怪物');
        const monsterHint = label('重新生成当前地图已死亡或已清除的怪物，不会传送玩家或切换地图。');
        monsterHint.SetAutoWrapText(true);
        monsterRow(monsterHint, 10);
        const monsterFeedback = label('点击下方按钮刷新当前地图怪物。');
        monsterFeedback.SetAutoWrapText(true);
        const monsterActions = new UE.HorizontalBox(game);
        monsterRow(monsterActions);
        button('刷新怪物', () => {
            const updateMonsterFeedback = message => {
                if (isValid(monsterFeedback)) monsterFeedback.SetText(text(message));
            };
            updateMonsterFeedback(refreshMonsters(updateMonsterFeedback));
        }, monsterActions, monsterFeedback);
        monsterRow(monsterFeedback);

        const gazeSettings = gaze.getSettings();
        const eyeContact = new UE.CheckBox(game);
        eyeContact.AddChild(label('面向镜头时与玩家对视'));
        eyeContact.SetIsChecked(gazeSettings.eyeContact);
        bind(eyeContact, 'OnCheckStateChanged', checked => {
            try {
                const current = gaze.getSettings();
                gaze.applySettings({ ...current, enabled: false, tracking: undefined, eyeContact: checked });
                eyeFeedback.SetText(text(checked
                    ? '面向镜头对视已开启，视线每 4 秒更新'
                    : '面向镜头对视已关闭'));
            } catch (error) {
                eyeContact.SetIsChecked(!checked);
                eyeFeedback.SetText(text(String(error.message || error)));
            }
        });
        eyeRow(eyeContact);
        eyeFeedback.SetText(text(gazeSettings.eyeContact
            ? '仅在面向镜头时更新视线，每 4 秒调整一次'
            : '面向镜头对视已关闭'));
        eyeRow(eyeFeedback);

        const catalog = getExpressions();
        const highDetailClips = catalog.filter(clip => clip.seq134);
        const clips = catalog.filter(clip => !clip.seq134);
        if (highDetailClips.length) {
            const highDetailRow = section(expressionTab.column, '高精度过场表情');
            const highDetailPicker = createDropdown(game, log);
            highDetailPicker.MaxListHeight = 300;
            const byName = new Map();
            for (const clip of highDetailClips) {
                const name = `Seq134 · 镜头${clip.name.slice(10, 12)}`;
                highDetailPicker.AddOption(name);
                byName.set(name, clip);
            }
            if (byName.has(lastHighDetailSelection)) highDetailPicker.SetSelectedOption(lastHighDetailSelection);
            else highDetailPicker.SetSelectedIndex(0);
            highDetailRow(highDetailPicker);
            const actions = new UE.HorizontalBox(game);
            highDetailRow(actions);
            const status = label('');
            status.SetAutoWrapText(true);
            button('播放', () => {
                const name = highDetailPicker.GetSelectedOption();
                const clip = byName.get(name);
                if (!clip) throw new Error('请选择一个片段');
                playExpression(clip);
                lastHighDetailSelection = name;
                status.SetText(text(`已选中 ${name}`));
            }, actions, status);
            button('停止', () => { stopExpression(); status.SetText(text('已停止播放')); }, actions, status);
            highDetailRow(status);
        }

        {
            const fullRow = section(fullCutsceneTab.column, '完整过场');
            const status = label('');
            status.SetAutoWrapText(true);
            let fullClips;
            try { fullClips = getFullCutscenes(); }
            catch (error) {
                log(`full cutscene catalog: ${error}`);
                fullClips = [{ name: 'Seq134', path: seq134Path, label: 'Seq134 · 新的约定' }];
            }
            const fullPicker = createDropdown(game, log);
            fullPicker.MaxListHeight = 300;
            const fullByLabel = new Map(fullClips.map(clip => [clip.label, clip]));
            for (const name of fullByLabel.keys()) fullPicker.AddOption(name);
            if (fullByLabel.has(lastFullCutsceneSelection)) fullPicker.SetSelectedOption(lastFullCutsceneSelection);
            else fullPicker.SetSelectedIndex(0);
            fullRow(fullPicker);

            const autoMap = '自动识别过场地图';
            const currentMap = '留在当前地图';
            let travelMaps = [];
            try { travelMaps = getCutsceneTravelMaps(game, isValid, log); }
            catch (error) { log(`cutscene map options: ${error}`); }
            const mapByLabel = new Map(travelMaps.map(({ map, label }) => [label, map]));
            mapByLabel.set(currentMap, '');
            const mapPicker = createDropdown(game, log);
            mapPicker.MaxListHeight = 240;
            mapPicker.AddOption(currentMap);
            mapPicker.AddOption(autoMap);
            for (const label of mapByLabel.keys()) {
                if (label !== currentMap) mapPicker.AddOption(label);
            }
            function showPreferredMap() {
                const clip = fullByLabel.get(fullPicker.GetSelectedOption());
                const preferred = preferredCutsceneMaps.get(clip?.path);
                const label = [...mapByLabel].find(([, map]) => map === preferred)?.[0];
                const explicitlyAutomatic = preferredCutsceneMaps.has(clip?.path) && preferred === undefined;
                mapPicker.SetSelectedOption(explicitlyAutomatic ? autoMap : label ?? currentMap);
            }
            showPreferredMap();
            bind(fullPicker, 'OnSelectionChanged', showPreferredMap);
            fullRow(mapPicker);

            const fullActions = new UE.HorizontalBox(game);
            fullRow(fullActions);
            button('播放选中过场', () => {
                const name = fullPicker.GetSelectedOption();
                const fullCutscene = fullByLabel.get(name);
                if (!fullCutscene) throw new Error('请选择一个完整过场');
                const mapLabel = mapPicker.GetSelectedOption();
                status.SetText(text(playExpression({ fullCutscene, travelMap: mapByLabel.get(mapLabel) })));
                preferredCutsceneMaps.set(fullCutscene.path, mapByLabel.get(mapLabel));
                lastFullCutsceneSelection = name;
            }, fullActions, status);
            button('结束播放（Esc）', () => {
                stopExpression();
                status.SetText(text('已结束播放'));
            }, fullActions, status);
            fullRow(status);
        }

        const playRow = section(expressionTab.column, '角色表情、台词与动画');
        const feedback = label('');
        feedback.SetAutoWrapText(true);
        const groups = new Set(['全部角色', cutsceneFaceGroup, cutsceneGroup, ...expressionGroups, ...clips.map(clip => clip.group)]);
        const group = createDropdown(game, log);
        for (const name of groups) group.AddOption(name);
        group.SetSelectedOption(groups.has(lastGroup) ? lastGroup : '全部角色');
        playRow(group);
        const filters = new UE.HorizontalBox(game);
        const voiceFilter = new UE.CheckBox(game);
        voiceFilter.AddChild(label('仅有语音'));
        voiceFilter.SetIsChecked(voicedOnly);
        filters.AddChildToHorizontalBox(voiceFilter);
        playRow(filters);
        const search = new UE.EditableTextBox(game);
        search.SetHintText(text('搜索中文台词或资源名'));
        playRow(search);
        const picker = createDropdown(game, log);
        picker.MaxListHeight = 300;
        playRow(picker);
        const byLabel = new Map();
        let faceCheck;
        function refresh() {
            lastGroup = group.GetSelectedOption() || '全部角色';
            const cutsceneOnly = lastGroup === cutsceneGroup;
            const faceOnly = lastGroup === cutsceneFaceGroup;
            voiceFilter.SetIsEnabled(!cutsceneOnly && !faceOnly);
            faceCheck?.SetVisibility(cutsceneOnly ? UE.ESlateVisibility.Visible : UE.ESlateVisibility.Collapsed);
            const query = UE.KismetTextLibrary.Conv_TextToString(search.GetText()).trim().toLowerCase();
            picker.ClearOptions();
            byLabel.clear();
            const items = cutsceneOnly ? getCutsceneClips() : faceOnly ? getCutsceneFaceClips(clips) : clips;
            for (const clip of items) {
                if (!cutsceneOnly && !faceOnly && lastGroup !== '全部角色' && clip.group !== lastGroup) continue;
                if (!cutsceneOnly && !faceOnly && voicedOnly && !clip.hasVoice) continue;
                if (!`${clip.label} ${clip.searchText}`.toLowerCase().includes(query)) continue;
                picker.AddOption(clip.label);
                byLabel.set(clip.label, clip);
            }
            const previous = cutsceneOnly ? [...byLabel.values()].find(clip => clip.path === lastCutscenePath)?.label : lastSelection;
            if (previous && picker.FindOptionIndex(previous) >= 0) picker.SetSelectedOption(previous);
            else if (picker.GetOptionCount()) picker.SetSelectedIndex(0);
            feedback.SetText(text(`${lastGroup} · 可选片段 ${picker.GetOptionCount()} 段`));
        }
        bind(group, 'OnSelectionChanged', refresh);
        bind(voiceFilter, 'OnCheckStateChanged', checked => { voicedOnly = checked; refresh(); });
        const faceActions = new UE.HorizontalBox(game);
        playRow(faceActions);
        button('筛选', refresh, faceActions, feedback);
        button('播放', () => {
            const name = picker.GetSelectedOption();
            const clip = byLabel.get(name);
            if (!clip) throw new Error('请选择一个片段');
            playExpression(clip);
            if (clip.group === cutsceneGroup) {
                lastCutscenePath = clip.path;
                refresh();
            } else lastSelection = name;
            feedback.SetText(text(`已选中 ${picker.GetSelectedOption()}`));
        }, faceActions, feedback);
        button('停止', () => { stopExpression(); feedback.SetText(text('已停止播放')); }, faceActions, feedback);
        faceCheck = button('检查面部轨', () => {
            const clip = byLabel.get(picker.GetSelectedOption());
            if (clip?.group !== cutsceneGroup) throw new Error('请选择一个过场动画');
            lastCutscenePath = clip.path;
            const result = inspectCutsceneFace(clip.path, isValid, log);
            refresh();
            feedback.SetText(text(`头颈动作已确认 · ${result}`));
        }, faceActions, feedback);
        playRow(feedback);
        refresh();

        const slot = new UE.GameViewportWidgetSlot();
        const topLeft = new UE.Vector2D();
        topLeft.X = 0;
        topLeft.Y = 0;
        const anchors = new UE.Anchors();
        anchors.Minimum = topLeft;
        anchors.Maximum = topLeft;
        slot.Anchors = anchors;
        slot.Alignment = topLeft;
        const size = viewportSize(game);
        const width = Math.min(bounds.width, size.X);
        const height = Math.min(bounds.height, size.Y);
        bounds = {
            x: clamp(bounds.x, 0, size.X - width), y: clamp(bounds.y, 0, size.Y - height), width, height,
        };
        slot.Offsets = margin(bounds.x, bounds.y, bounds.width, bounds.height);
        slot.ZOrder = 1000011;
        slot.bAutoRemoveOnWorldRemoved = true;
        panel = { game, viewport, root, controller, previousCursor: controller.bShowMouseCursor, bindings, playbackClock,
            updateLod() {
                const tab = tabs[pages.GetActiveWidgetIndex()];
                if (tab !== lodTab && tab !== sceneLodTab) return;
                const now = Date.now();
                if (now < nextLodRefresh) return;
                nextLodRefresh = now + 500;
                if (tab === lodTab) refreshLodSafely();
                else refreshSceneTarget();
            } };
        try {
            if (!viewport.AddWidget(root, slot)) throw new Error('无法显示眨眼间隔面板');
            controller.bShowMouseCursor = true;
            UE.WidgetBlueprintLibrary.SetInputMode_GameAndUIEx(controller, null, UE.EMouseLockMode.DoNotLock, false, true);
        } catch (error) {
            close();
            throw error;
        }
    }

    function checkController(controller) {
        if (!panel) return;
        const { viewport, root, drag } = panel;
        if (panel.controller !== controller || !isValid(controller) || !isValid(viewport) || !isValid(root) || !viewport.IsWidgetAdded(root)) {
            close();
            return;
        }
        if (!controller.bShowMouseCursor) controller.bShowMouseCursor = true;
        panel.updateLod();
        if (!drag) return;
        if (!drag.handle.IsPressed()) {
            panel.drag = undefined;
            return;
        }
        updateDrag();
    }

    function updateDrag() {
        const { game, viewport, root, drag } = panel;
        if (!drag) return;
        const pointer = UE.WidgetLayoutLibrary.GetMousePositionOnViewport(game);
        const size = viewportSize(game);
        const { initial } = drag;
        const dx = pointer.X - drag.x;
        const dy = pointer.Y - drag.y;
        const next = { ...initial };
        if (drag.resizing) {
            next.width = clamp(initial.width + dx, minimumWidth, size.X - initial.x);
            next.height = clamp(initial.height + dy, minimumHeight, size.Y - initial.y);
        } else {
            next.x = clamp(initial.x + dx, 0, size.X - initial.width);
            next.y = clamp(initial.y + dy, 0, size.Y - initial.height);
        }
        if (next.x === bounds.x && next.y === bounds.y && next.width === bounds.width && next.height === bounds.height) return;
        const slot = viewport.GetWidgetSlot(root);
        slot.Offsets = margin(next.x, next.y, next.width, next.height);
        viewport.SetWidgetSlot(root, slot);
        bounds = next;
    }

    function setPlaybackTime(seconds) {
        if (!panel) return false;
        if (panel.playbackSeconds !== seconds) {
            panel.playbackSeconds = seconds;
            panel.playbackClock.SetVisibility(seconds === undefined ? UE.ESlateVisibility.Collapsed : UE.ESlateVisibility.HitTestInvisible);
            if (seconds !== undefined) panel.playbackClock.SetText(text(`已播放 ${seconds} 秒`));
        }
        return true;
    }

    return { open, close, checkController, setPlaybackTime };
};

function viewportSize(game) {
    const geometry = UE.WidgetLayoutLibrary.GetViewportWidgetGeometry(game);
    return UE.SlateBlueprintLibrary.GetLocalSize(geometry);
}

const clamp = (value, minimum, maximum) => Math.min(Math.max(minimum, value), Math.max(0, maximum));
