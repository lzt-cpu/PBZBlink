'use strict';

const UE = require('ue');
const { minimumInterval } = require('./clock');
const { expressionGroups } = require('./expression-catalog');
const { createFaceScan } = require('./seq001-face');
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

exports.createIntervalPanel = function createIntervalPanel(getIntervalMs, applyInterval, getExpressions, playExpression, stopExpression, isValid, log, gaze, avatarLod, sceneLod, refreshMonsters, transport) {
    const faceScans = new Map();
    let faceScene;
    let panel;
    let lastSelection = '';
    let lastHighDetailSelection = '';
    let faceSpeed = 1;
    let faceStart = 0;
    let lastFullCutsceneSelection = '';
    const fullStarts = new Map();
    const fullDurations = new Map();
    let lastCutscenePath;
    let lastGroup = '全部角色';
    let voicedOnly = false;
    const inset = 16;
    let bounds = { width: 620, height: 688 };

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
        background.A = 0.75;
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

        function bindDrag(handle, resizing, restore = false) {
            handle.IsFocusable = false;
            handle.SetClickMethod(UE.EButtonClickMethod.DownAndUp);
            handle.SetTouchMethod(UE.EButtonTouchMethod.DownAndUp);
            bind(handle, 'OnPressed', () => {
                if (!panel) return;
                if (restore) {
                    panel.restoreDragged = false;
                    if (!panel.compact) return;
                }
                const pointer = UE.WidgetLayoutLibrary.GetMousePositionOnViewport(game);
                panel.drag = { handle, resizing, restore, x: pointer.X, y: pointer.Y, initial: panel.compact ?? bounds };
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
        const headerSlot = column.AddChildToVerticalBox(header);
        headerSlot.SetPadding(margin(0, 0, 0, 10));
        bindDrag(title, false);

        function wrappingButtons() {
            const bar = new UE.WrapBox(game);
            bar.SetHorizontalAlignment(UE.EHorizontalAlignment.HAlign_Left);
            const spacing = new UE.Vector2D();
            spacing.X = 8;
            spacing.Y = 6;
            bar.SetInnerSlotPadding(spacing);
            return bar;
        }
        const tabBar = wrappingButtons();
        row(tabBar, 8);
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
        function section(container, title, notice) {
            const border = new UE.Border(game);
            border.SetBrushColor(slateColor(0.08, 0.11, 0.15, 0.97).SpecifiedColor);
            border.SetPadding(margin(12, 9, 12, 6));
            const contents = new UE.VerticalBox(game);
            border.AddChild(contents);
            addRow(container, border, 10);
            const heading = label(title);
            heading.SetColorAndOpacity(slateColor(0.52, 0.82, 1, 1));
            if (notice) {
                const header = new UE.HorizontalBox(game);
                header.AddChildToHorizontalBox(heading).SetPadding(margin(0, 0, 14, 0));
                header.AddChildToHorizontalBox(notice).SetSize(fill);
                addRow(contents, header, 8);
            } else addRow(contents, heading, 8);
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
        const hairRow = section(lodTab.column, '主角发色');
        const hairPicker = createDropdown(game, log);
        const stages = new Map([['跟随游戏', ''], ['健康期（Health）', 'Health'],
            ['受伤阶段 30', 'Injured30'], ['受伤阶段 60', 'Injured60'], ['受伤阶段 100', 'Injured100']]);
        for (const name of stages.keys()) hairPicker.AddOption(name);
        hairRow(hairPicker);
        const hairNote = label('');
        hairNote.SetAutoWrapText(true);
        hairRow(hairNote);
        const skinRow = section(lodTab.column, '主角皮肤');
        const skinPicker = createDropdown(game, log);
        for (const name of stages.keys()) skinPicker.AddOption(name);
        skinRow(skinPicker);
        const skinNote = label('');
        skinNote.SetAutoWrapText(true);
        skinRow(skinNote);
        const lookRow = section(lodTab.column, '过场外观');
        const lookStatus = label('');
        lookStatus.SetAutoWrapText(true);
        const lookBoxes = new Map();
        let syncingLook = false;
        bind(skinPicker, 'OnSelectionChanged', name => {
            if (syncingLook || !stages.has(name)) return;
            try {
                avatarLod.look.setSkinStage(stages.get(name));
                skinNote.SetText(text(''));
            } catch (e) {
                skinNote.SetText(text(String(e.message || e)));
                log('skin stage ' + e);
            } finally { syncLook(); }
        });
        let hairWarning;
        bind(hairPicker, 'OnSelectionChanged', name => {
            if (syncingLook || !stages.has(name)) return;
            try {
                avatarLod.look.setStage(stages.get(name));
                hairWarning = undefined;
            } catch (e) {
                hairWarning = String(e.message || e);
                log('hair stage ' + e);
            } finally { syncLook(); }
        });
        let lastHairNote;
        function syncLook() {
            syncingLook = true;
            try {
                for (const [name, value] of stages) {
                    if (value === avatarLod.look.skinStage() && skinPicker.GetSelectedOption() !== name) skinPicker.SetSelectedOption(name);
                    if (value === avatarLod.look.stage() && hairPicker.GetSelectedOption() !== name) hairPicker.SetSelectedOption(name);
                }
                const note = hairWarning || (avatarLod.look.has('hair') ? '取消勾选过场头发后可看到阶段发色' : '仅改变原版头发，不影响剧情');
                if (note !== lastHairNote) hairNote.SetText(text(note));
                lastHairNote = note;
                for (const [key, box] of lookBoxes) {
                    const active = avatarLod.look.has(key);
                    if (box.IsChecked() !== active) box.SetIsChecked(active);
                }
            } finally { syncingLook = false; }
        }
        function lookOption(key, title, row, status) {
            const box = new UE.CheckBox(game);
            box.AddChild(label(title));
            lookBoxes.set(key, box);
            row(box);
            bind(box, 'OnCheckStateChanged', checked => {
                if (syncingLook) return;
                try {
                    avatarLod.look.set(key, checked);
                    status.SetText(text(''));
                } catch (e) {
                    status.SetText(text(String(e.message || e)));
                    log('avatar look ' + key + ': ' + e);
                } finally { syncLook(); }
            });
        }
        for (const [key, title] of [['brow', '过场眉毛'], ['lash', '过场睫毛'], ['hair', '过场头发']])
            lookOption(key, title, lookRow, lookStatus);
        const lookActions = wrappingButtons();
        lookRow(lookActions);
        button('一键还原外观', () => {
            avatarLod.look.reset();
            skinNote.SetText(text(''));
            hairWarning = undefined;
            syncLook();
            lookStatus.SetText(text('已还原外观'));
        }, lookActions, lookStatus);
        lookRow(lookStatus);
        const clothRow = section(lodTab.column, '过场服装（序章）');
        const clothStatus = label('');
        clothStatus.SetAutoWrapText(true);
        for (const [key, title] of [['upper', '过场上衣'], ['skirt', '过场下摆'], ['cape', '过场披风'], ['scarf', '过场围巾']])
            lookOption(key, title, clothRow, clothStatus);
        const clothActions = wrappingButtons();
        clothRow(clothActions);
        button('一键还原服装', () => {
            avatarLod.look.resetClothes();
            syncLook();
            clothStatus.SetText(text('已还原服装'));
        }, clothActions, clothStatus);
        clothRow(clothStatus);
        syncLook();
        let lodOptionsKey;
        let lodMessage;
        let refreshingLod = false;
        let nextLodRefresh = 0;
        function refreshLod() {
            syncLook();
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
            const message = `头部 ${head} · 身体 ${body}${waiting}` + (state.notice ? ' · ' + state.notice : '');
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
        const blinkBox = new UE.CheckBox(game);
        blinkBox.AddChild(label('启用自动眨眼'));
        blinkBox.SetIsChecked(transport.blinkEnabled());
        eyeRow(blinkBox);
        eyeRow(label('眨眼间隔（秒）'));
        const field = new UE.EditableTextBox(game);
        field.SelectAllTextWhenFocused = true;
        field.SetText(text(String(getIntervalMs() / 1000)));
        eyeRow(field);
        const eyeFeedback = label(`至少 ${minimumInterval / 1000} 秒，点击应用后保存间隔`);
        bind(blinkBox, 'OnCheckStateChanged', checked => {
            try {
                transport.setBlinkEnabled(checked);
                eyeFeedback.SetText(text(checked ? '自动眨眼已开启' : '自动眨眼已关闭'));
            } catch (error) { eyeFeedback.SetText(text(String(error.message || error))); }
        });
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
                    if (typeof feedback === 'function') feedback(String(error.message || error));
                    else if (feedback && isValid(feedback)) feedback.SetText(text(String(error.message || error)));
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
            eyeFeedback.SetText(text(`已保存眨眼间隔 ${getIntervalMs() / 1000} 秒`));
        }, actions, eyeFeedback);
        const minimize = button('最小化', () => {
            if (!panel || panel.restoreDragged) return;
            const folding = !panel.compact;
            const next = panelBounds(panel.compact ?? bounds, bounds, viewportSize(game), folding);
            const slot = viewport.GetWidgetSlot(root);
            slot.Offsets = margin(next.x, next.y, next.width, next.height);
            viewport.SetWidgetSlot(root, slot);
            panel.drag = undefined;
            panel.compact = folding ? next : undefined;
            if (!folding) bounds = next;
            background.A = folding ? 0.45 : 0.75;
            root.SetBrushColor(background);
            minimize.SetRenderOpacity(folding ? 0.45 : 1);
            titleLabel.SetVisibility(folding ? UE.ESlateVisibility.Collapsed : UE.ESlateVisibility.HitTestInvisible);
            title.SetBackgroundColor(slateColor(1, 1, 1, folding ? 0 : 1).SpecifiedColor);
            for (const widget of [tabBar, pages, grip, closeButton]) {
                widget.SetVisibility(folding ? UE.ESlateVisibility.Collapsed : UE.ESlateVisibility.Visible);
            }
            content.SetPadding(folding ? margin(8, 6, 8, 6) : margin(16, 12, 16, 23));
            headerSlot.SetPadding(margin(0, 0, 0, folding ? 0 : 10));
            minimize.GetChildAt(0).SetText(text(folding ? '还原' : '最小化'));
        }, header);
        bindDrag(minimize, false, true);
        const closeButton = button('关闭', close, header);

        const monsterRow = section(refreshMonsterTab.column, '当前地图怪物');
        const monsterHint = label('重置地图 AI 死亡记录，由游戏按区域生成怪物。不会重置剧情任务。');
        monsterHint.SetAutoWrapText(true);
        monsterRow(monsterHint, 10);
        const monsterFeedback = label('点击下方按钮刷新当前地图怪物。');
        monsterFeedback.SetAutoWrapText(true);
        const monsterActions = new UE.HorizontalBox(game);
        monsterRow(monsterActions);
        button('刷新怪物', () => {
            const showResult = message => {
                if (isValid(monsterFeedback)) monsterFeedback.SetText(text(message));
            };
            showResult(refreshMonsters(showResult));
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
        const holdIdle = new UE.CheckBox(game);
        const idleTitle = '禁止主角播放待机动画';
        const idleLabel = label(idleTitle);
        let idleStatus = '';
        holdIdle.AddChild(idleLabel);
        holdIdle.SetIsChecked(transport.idleBody.enabled());
        bind(holdIdle, 'OnCheckStateChanged', checked => transport.idleBody.set(checked));
        addRow(expressionTab.column, holdIdle, 8);
        let fullClips;
        try { fullClips = getFullCutscenes(isValid, log); }
        catch (error) {
            log(`full cutscene catalog: ${error}`);
            fullClips = [{ name: 'Seq134', path: seq134Path, label: 'Seq134 · 新的约定' }];
        }
        const highDetailClips = catalog.filter(clip => clip.seq134);
        const clips = catalog.filter(clip => !clip.seq134);
        let updateFaces;
        {
            const highDetailRow = section(expressionTab.column, '高精度过场表情');
            const scenePicker = createDropdown(game, log);
            scenePicker.MaxListHeight = 300;
            const scenes = new Map(fullClips.map(scene => [scene.label, scene]));
            for (const name of scenes.keys()) scenePicker.AddOption(name);
            if (faceScene) scenePicker.SetSelectedOption(faceScene.label);
            else scenePicker.ClearSelection();
            highDetailRow(scenePicker);
            const loadRow = new UE.HorizontalBox(game);
            highDetailRow(loadRow);
            const progress = label('');
            progress.SetAutoWrapText(true);
            highDetailRow(progress);
            const highDetailPicker = createDropdown(game, log);
            highDetailPicker.MaxListHeight = 300;
            const byName = new Map();
            let faceScan = faceScans.get(faceScene?.path);
            let added = 0;
            function appendFaces() {
                if (!faceScan) {
                    highDetailPicker.SetIsEnabled(false);
                    progress.SetText(text('请选择过场，再点击加载表情'));
                    return;
                }
                while (added < faceScan.clips.length) {
                    const clip = faceScan.clips[added++];
                    highDetailPicker.AddOption(clip.label);
                    byName.set(clip.label, clip);
                }
                highDetailPicker.SetIsEnabled(added > 0);
                const detail = !faceScan.done ? `正在提取，已找到 ${added} 个片段…` :
                    added ? `已加载 ${added} 个主角表情片段` : '未找到可读取的主角表情';
                progress.SetText(text(faceScene.name + ' · ' + detail));
            }
            appendFaces();
            updateFaces = () => {
                if (!faceScan || faceScan.done) return;
                faceScan.advance(Date.now());
                if (faceScan.done || added !== faceScan.clips.length) appendFaces();
            };
            const current = byName.get(lastHighDetailSelection);
            if (current && transport.position(current.name) !== undefined) highDetailPicker.SetSelectedOption(lastHighDetailSelection);
            else highDetailPicker.ClearSelection();
            highDetailRow(highDetailPicker);
            const timeLabel = label('');
            highDetailRow(timeLabel, 2);
            const timeline = new UE.Slider(game);
            timeline.SetStepSize(0.001);
            highDetailRow(timeline);
            const speedLabel = label('');
            highDetailRow(speedLabel, 2);
            const speedBar = new UE.Slider(game);
            speedBar.SetMinValue(0.1);
            speedBar.SetMaxValue(4);
            speedBar.SetStepSize(0.1);
            highDetailRow(speedBar);
            function fadeControl(title, initial, apply) {
                const fadeLabel = label('');
                highDetailRow(fadeLabel, 2);
                const fadeBar = new UE.Slider(game);
                fadeBar.SetMinValue(0);
                fadeBar.SetMaxValue(2);
                fadeBar.SetStepSize(0.01);
                highDetailRow(fadeBar);
                function changeFade(seconds) {
                    const value = apply(seconds);
                    fadeLabel.SetText(text(`${title}时间 ${value.toFixed(2)} 秒`));
                    if (Math.abs(fadeBar.GetValue() - value) > 0.00001) fadeBar.SetValue(value);
                }
                changeFade(initial);
                bind(fadeBar, 'OnValueChanged', changeFade);
                return changeFade;
            }
            const changeFade = fadeControl('淡入', transport.getBlendIn(), transport.setBlendIn);
            const changeOut = fadeControl('淡出', transport.getBlendOut(), transport.setBlendOut);
            let selected, duration, dragging = false, syncing = false, shown;
            function renderTime() {
                if (!selected) return;
                const value = transport.position(selected.name) ?? faceStart;
                if (shown === value) return;
                shown = value;
                syncing = true;
                try {
                    if (!dragging) timeline.SetValue(value);
                    timeLabel.SetText(text(`进度 ${(duration * value).toFixed(2)} / ${duration.toFixed(2)} 秒    播放起点 ${(duration * faceStart).toFixed(2)} 秒`));
                } finally { syncing = false; }
            }
            function choose(name) {
                selected = byName.get(name);
                if (name !== lastHighDetailSelection) faceStart = 0;
                lastHighDetailSelection = name;
                timeline.SetIsEnabled(Boolean(selected));
                if (!selected) {
                    timeline.SetValue(0);
                    timeLabel.SetText(text('请选择高精度过场表情'));
                    return;
                }
                duration = transport.duration(selected) / 1000;
                shown = undefined;
                renderTime();
            }
            function seek(value, preview = true) {
                if (syncing || !selected) return;
                const position = Math.min(0.999, Math.max(0, value));
                try {
                    if (preview) {
                        const result = transport.seek(selected, position, faceSpeed);
                        if (result) status.SetText(text(result + ' · ' + lastHighDetailSelection));
                    } else transport.adjust(selected.name, position);
                    faceStart = position;
                } catch (error) {
                    status.SetText(text(String(error.message || error)));
                    log('face seek: ' + error);
                }
                shown = undefined;
                renderTime();
            }
            function changeSpeed(value) {
                if (syncing) return;
                faceSpeed = Math.round(value * 10) / 10;
                if (selected) transport.adjust(selected.name, undefined, faceSpeed);
                speedLabel.SetText(text(`播放速度 ${faceSpeed.toFixed(1)}×`));
                syncing = true;
                try { speedBar.SetValue(faceSpeed); } finally { syncing = false; }
            }
            choose(highDetailPicker.GetSelectedOption());
            changeSpeed(faceSpeed);
            bind(highDetailPicker, 'OnSelectionChanged', name => { if (byName.has(name)) choose(name); });
            bind(timeline, 'OnMouseCaptureBegin', () => { dragging = true; });
            bind(timeline, 'OnMouseCaptureEnd', () => { dragging = false; shown = undefined; });
            bind(timeline, 'OnValueChanged', value => seek(value));
            bind(speedBar, 'OnValueChanged', changeSpeed);
            const scanFaces = updateFaces;
            let lastFaceState;
            const actions = wrappingButtons();
            highDetailRow(actions);
            const status = label('');
            status.SetAutoWrapText(true);
            button('加载表情', () => {
                const scene = scenes.get(scenePicker.GetSelectedOption());
                if (!scene) throw new Error('请先选择过场');
                let scan = faceScans.get(scene.path);
                if (!scan || (scan.done && !scan.clips.length)) {
                    scan = scene.name === 'Seq134' ? {
                        done: true,
                        clips: highDetailClips.map(clip => ({
                            ...clip, label: 'Seq134 · 镜头' + clip.name.slice(10, 12),
                        })),
                    } : createFaceScan(isValid, log, scene);
                    faceScans.set(scene.path, scan);
                }
                if (scan !== faceScan) {
                    faceScene = scene;
                    faceScan = scan;
                    added = 0;
                    byName.clear();
                    highDetailPicker.ClearOptions();
                    highDetailPicker.ClearSelection();
                    choose('');
                    status.SetText(text(''));
                }
                appendFaces();
            }, loadRow, progress);
            button('播放', () => {
                const name = highDetailPicker.GetSelectedOption();
                const clip = byName.get(name);
                if (!clip) throw new Error('请选择一个片段');
                playExpression({ ...clip, position: faceStart, speed: faceSpeed });
                lastHighDetailSelection = name;
                status.SetText(text(`已选中 ${name}`));
            }, actions, status);
            const pauseFace = button('暂停', () => {
                if (!selected) return;
                const pause = !transport.isPaused();
                transport.setPaused(selected.name, pause);
                status.SetText(text(pause ? '已定格，可拖动进度条选帧' : '正在播放 ' + lastHighDetailSelection));
                refreshPause();
            }, actions, status);
            function refreshPause() {
                const active = !!selected && transport.position(selected.name) !== undefined;
                const caption = active && transport.isPaused() ? '继续' : '暂停';
                if (lastFaceState === caption + active) return;
                pauseFace.GetChildAt(0).SetText(text(caption));
                pauseFace.SetIsEnabled(active);
                lastFaceState = caption + active;
            }
            refreshPause();
            updateFaces = () => { scanFaces(); refreshPause(); refreshIdle(); if (!dragging) renderTime(); };
            button('停止并还原', () => { stopExpression(); status.SetText(text('已停止播放')); }, actions, status);
            button('回到开头', () => seek(0, false), actions, status);
            button('恢复原速', () => changeSpeed(1), actions, status);
            button('重置淡入淡出', () => { changeFade(0.2); changeOut(0.2); }, actions, status);
            highDetailRow(status);
            const idle = transport.idleFace;
            const idleInfo = label('');
            idleInfo.SetAutoWrapText(true);
            highDetailRow(idleInfo, 6);
            const intervalText = label('');
            highDetailRow(intervalText, 2);
            const intervalBar = new UE.Slider(game);
            intervalBar.SetMinValue(0);
            intervalBar.SetMaxValue(120);
            intervalBar.SetStepSize(0.5);
            intervalBar.SetValue(idle.interval);
            highDetailRow(intervalBar);
            const idleActions = wrappingButtons();
            highDetailRow(idleActions);
            button('设为待机表情', () => {
                if (!selected) throw new Error('请先选择高精度表情');
                transport.setIdleFace({ ...selected, position: faceStart, speed: faceSpeed,
                    idle: { in: transport.getBlendIn(), out: transport.getBlendOut() } });
                status.SetText(text('已保存当前片段和播放参数'));
                refreshIdle();
            }, idleActions, status);
            const clearIdle = button('清除待机表情', () => {
                transport.setIdleFace(undefined);
                status.SetText(text('已关闭待机表情'));
                refreshIdle();
            }, idleActions, status);
            let displayedIdle, displayedWarning;
            function refreshIdle() {
                const clip = idle.clip;
                if (displayedIdle === (clip || null) && displayedWarning === idle.warning) return;
                displayedWarning = idle.warning;
                displayedIdle = clip || null;
                clearIdle.SetIsEnabled(!!clip);
                idleInfo.SetText(text((idle.warning ? idle.warning + ' · ' : '') + (clip ?
                    `待机表情 · ${clip.label || clip.name}  起点 ${(clip.position * transport.duration(clip) / 1000).toFixed(2)} 秒  ${clip.speed.toFixed(1)}×  淡入 ${clip.idle.in.toFixed(2)} 秒  淡出 ${clip.idle.out.toFixed(2)} 秒` :
                    '待机表情 · 未设置')));
            }
            function changeInterval(value) {
                transport.setIdleInterval(Math.round(value * 2) / 2);
                intervalText.SetText(text(`全程循环 · 播完后间隔 ${idle.interval.toFixed(1)} 秒`));
            }
            bind(intervalBar, 'OnValueChanged', changeInterval);
            changeInterval(idle.interval);
            refreshIdle();
        }

        let updateFullProgress;
        {
            const status = label('');
            status.SetAutoWrapText(false);
            status.SetTextOverflowPolicy(UE.ETextOverflowPolicy.Ellipsis);
            status.SetVisibility(UE.ESlateVisibility.Visible);
            function showNotice(message) {
                if (!isValid(status)) return;
                status.SetText(text(message.replace(/[\r\n]+/g, ' ')));
                status.SetToolTipText(text(message));
            }
            const fullRow = section(fullCutsceneTab.column, '完整过场', status);
            const skipNative = new UE.CheckBox(game);
            skipNative.AddChild(label('禁止原生剧情过场'));
            skipNative.SetToolTipText(text('仅在 Mod 加载地图和播放完整过场时强制跳过原生剧情，可能推进任务。退出后恢复原设置。'));
            skipNative.SetIsChecked(transport.blocksNative());
            bind(skipNative, 'OnCheckStateChanged', checked => {
                try { transport.setBlockNative(checked); }
                catch (error) {
                    skipNative.SetIsChecked(transport.blocksNative());
                    showNotice(String(error.message || error));
                }
            });
            fullRow(skipNative, 6);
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
            mapPicker.AddOption(autoMap);
            mapPicker.AddOption(currentMap);
            for (const label of mapByLabel.keys()) {
                if (label !== currentMap) mapPicker.AddOption(label);
            }
            mapPicker.SetSelectedOption(autoMap);
            fullRow(mapPicker);

            const fullTime = label('');
            fullTime.SetAutoWrapText(true);
            fullRow(fullTime, 2);
            const fullBar = new UE.Slider(game);
            fullBar.SetStepSize(0.001);
            fullRow(fullBar);
            let dragging = false, syncing = false, pending, lastText, lastNotice;
            let nextPreview = 0;
            const selectedScene = () => fullByLabel.get(fullPicker.GetSelectedOption());
            function formatTime(ms) {
                const tenths = Math.floor(ms / 100);
                return Math.floor(tenths / 600) + ':' + ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
            }
            let lastPauseState;
            updateFullProgress = () => {
                const clip = selectedScene();
                const live = clip && transport.fullProgress(clip.path);
                const canPause = Boolean(live?.ready && !live.held);
                const pauseCaption = live?.paused || live?.held ? '继续' : '暂停';
                const pauseState = pauseCaption + canPause;
                if (pauseState !== lastPauseState) {
                    pauseButton.GetChildAt(0).SetText(text(pauseCaption));
                    pauseButton.SetIsEnabled(canPause);
                    lastPauseState = pauseState;
                }
                if (!clip) return;
                if (live?.duration > 0) fullDurations.set(clip.path, live.duration);
                const duration = fullDurations.get(clip.path);
                const start = fullStarts.get(clip.path) ?? 0;
                const ratio = pending ?? live?.queued ?? (duration && Number.isFinite(live?.position)
                    ? Math.min(1, Math.max(0, live.position / duration)) : start);
                const display = value => duration ? formatTime(value * duration) : (value * 100).toFixed(1) + '%';
                const notice = live?.held ? '片尾已暂停，可重播或退出过场' :
                    live?.loading ? live.loading + (live.queued != null ? ' · 起点已记录' : '') :
                    live?.paused ? '已暂停，可拖动进度条查看画面' : live ? '正在播放 ' + clip.name : '';
                if (notice !== lastNotice) {
                    showNotice(notice);
                    lastNotice = notice;
                }
                const caption = (live ? '进度 ' : '播放起点 ') + display(ratio) +
                    (duration ? ' / ' + formatTime(duration) : '') + (live ? '    起点 ' + display(start) : '');
                if (lastText === caption) return;
                lastText = caption;
                fullTime.SetText(text(caption));
                if (!dragging) {
                    syncing = true;
                    try { fullBar.SetValue(ratio); } finally { syncing = false; }
                }
            };
            function commitFullSeek(preview = false) {
                const clip = selectedScene();
                const value = pending;
                if (!preview) pending = undefined;
                if (!clip || value == null) return;
                try {
                    transport.seekFull(clip.path, value);
                    lastNotice = undefined;
                    if (!preview) fullStarts.set(clip.path, value);
                } catch (error) {
                    showNotice('跳转失败，' + String(error.message || error));
                    log('full cutscene seek: ' + error);
                }
                lastText = undefined;
                updateFullProgress();
            }
            bind(fullPicker, 'OnSelectionChanged', () => {
                lastNotice = undefined;
                pending = undefined;
                dragging = false;
                lastText = undefined;
                updateFullProgress();
            });
            bind(fullBar, 'OnMouseCaptureBegin', () => { dragging = true; nextPreview = 0; });
            bind(fullBar, 'OnMouseCaptureEnd', () => { dragging = false; commitFullSeek(); });
            bind(fullBar, 'OnValueChanged', value => {
                if (syncing) return;
                pending = Math.min(1, Math.max(0, value));
                if (!dragging) commitFullSeek();
                else if (Date.now() >= nextPreview && transport.fullProgress(selectedScene()?.path)) {
                    nextPreview = Date.now() + 120;
                    commitFullSeek(true);
                } else updateFullProgress();
            });
            const fullActions = wrappingButtons();
            fullRow(fullActions);
            button('播放选中过场', () => {
                const name = fullPicker.GetSelectedOption();
                const fullCutscene = fullByLabel.get(name);
                if (!fullCutscene) throw new Error('请选择一个完整过场');
                if (transport.traveling()) return showNotice('正在加载过场地图，请稍候');
                const mapLabel = mapPicker.GetSelectedOption();
                playExpression({ fullCutscene, travelMap: mapByLabel.get(mapLabel), position: 0 });
                fullStarts.clear();
                pending = undefined;
                dragging = false;
                nextPreview = 0;
                lastText = undefined;
                lastNotice = undefined;
                updateFullProgress();
                lastFullCutsceneSelection = name;
            }, fullActions, showNotice);
            const pauseButton = button('暂停', () => {
                const clip = selectedScene();
                if (!clip) throw new Error('请选择过场');
                const live = transport.fullProgress(clip.path);
                if (!live?.ready || live.held) return updateFullProgress();
                transport.pauseFull(clip.path, !live.paused);
                lastNotice = undefined;
                updateFullProgress();
            }, fullActions, showNotice);
            updateFullProgress();
            button('回到开头', () => { pending = 0; commitFullSeek(); }, fullActions, showNotice);
            button('退出过场（Esc）', () => {
                const message = transport.returnFull();
                if (!isValid(status)) return;
                updateFullProgress();
                showNotice(message);
            }, fullActions, showNotice);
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
        const faceActions = wrappingButtons();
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
            x: clamp(bounds.x ?? (size.X - width - inset), 0, size.X - width),
            y: clamp(bounds.y ?? inset, 0, size.Y - height),
            width, height,
        };
        slot.Offsets = margin(bounds.x, bounds.y, bounds.width, bounds.height);
        slot.ZOrder = 1000011;
        slot.bAutoRemoveOnWorldRemoved = true;
        panel = { game, viewport, root, controller, previousCursor: controller.bShowMouseCursor, bindings,
            updateLod() {
                const tab = tabs[pages.GetActiveWidgetIndex()];
                if (tab === fullCutsceneTab) updateFullProgress();
                if (tab === eyeTab && blinkBox.IsChecked() !== transport.blinkEnabled()) blinkBox.SetIsChecked(transport.blinkEnabled());
                if (tab === expressionTab) {
                    if (holdIdle.IsChecked() !== transport.idleBody.enabled()) holdIdle.SetIsChecked(transport.idleBody.enabled());
                    if (idleStatus !== transport.idleBody.status()) {
                        idleStatus = transport.idleBody.status();
                        idleLabel.SetText(text(idleStatus ? idleTitle + ' · ' + idleStatus : idleTitle));
                    }
                    updateFaces?.();
                }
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
        if (drag.restore && !panel.restoreDragged) {
            if (Math.hypot(dx, dy) < 5) return;
            panel.restoreDragged = true;
        }
        const next = { ...initial };
        if (drag.resizing) {
            next.width = clamp(initial.width + dx, minimumWidth, size.X - initial.x);
            next.height = clamp(initial.height + dy, minimumHeight, size.Y - initial.y);
        } else {
            next.x = clamp(initial.x + dx, 0, size.X - initial.width);
            next.y = clamp(initial.y + dy, 0, size.Y - initial.height);
        }
        const current = panel.compact ?? bounds;
        if (next.x === current.x && next.y === current.y && next.width === current.width && next.height === current.height) return;
        const slot = viewport.GetWidgetSlot(root);
        slot.Offsets = margin(next.x, next.y, next.width, next.height);
        viewport.SetWidgetSlot(root, slot);
        if (panel.compact) panel.compact = next;
        else bounds = next;
    }

    return { open, close, checkController };
};

function panelBounds(current, expanded, size, folding) {
    const width = Math.min(size.X, folding ? 120 : expanded.width);
    const height = Math.min(size.Y, folding ? 56 : expanded.height);
    return {
        x: clamp(current.x + current.width - width, 0, size.X - width),
        y: clamp(current.y, 0, size.Y - height),
        width, height,
    };
}

function viewportSize(game) {
    const geometry = UE.WidgetLayoutLibrary.GetViewportWidgetGeometry(game);
    return UE.SlateBlueprintLibrary.GetLocalSize(geometry);
}

const clamp = (value, minimum, maximum) => Math.min(Math.max(minimum, value), Math.max(0, maximum));
