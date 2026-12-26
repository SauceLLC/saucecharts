/**
 * @module line
 */
import * as common from './common.mjs';
import * as colorMod from './color.mjs';


/**
 * Brush event
 *
 * @event brush
 * @type {object}
 * @property {boolean} active - The selection is set and visible on the chart
 * @property {boolean} livePointer - A pointer interaction is live
 * @property {("pointer"|"snap"|"api")} source - What triggered the brush
 * @property {module:common.Chart} chart
 * @property {number} [xValueStart]
 * @property {number} [xValueEnd]
 * @property {number} [xCoordStart]
 * @property {number} [xCoordEnd]
 */

/**
 * @typedef {object} LineChartOptions
 * @property {boolean} [hidePoints] - Hide the data marker points on the line
 * @property {object} [brush] - Brush (i.e. selection) options
 * @property {boolean} [brush.disabled]
 * @property {("data"|"visual")} [brush.type="data"] - Customize the brush anchors during
 *           pointer interaction
 * @property {("data"|"visual"|null)} [brush.zoomType="data"] - Customize the zoom
 *           type for pointer based brushing; set to null to disable zoom on brush finish
 * @property {boolean} [brush.showTooltip] - Allow showing tooltip when actively brushing
 * @property {boolean} [brush.clipMask] - Visually clip the brush selection to the data area
 * @property {boolean} [brush.shared] - When this chart is part of a group of charts,
 *                     pointer interactions can trigger a brush update for multiple chart
 *                     instances who all have this property set to true.
 * @property {boolean} [brush.passive] - Do not allow pointer interaction
 * @property {boolean} [brush.snap] - Snap the brush to the nearest data entries
 * @property {number} [brush.handleWidth=6] - How wide to make the brush size handles
 * @property {number} [brush.minPointerSpan=4] - How many pixels a pointer must move to satisfy
 *           a new brush selection
 */

/**
 * A visual block highlight for a line chart.  Essentially a way to colorize regions of
 * line chart.
 *
 * @typedef {object} LineChartSegment
 * @property {number} x - The left x data value to begin this segment at
 * @property {number} width - Width in data value units
 * @property {number} [y=yMax] - The top y data value to begin the segment at
 * @property {number} [height=y-yMin] - Height in data value units
 * @property {module:color~ColorParsable} [color] - Fill color or gradient for region
 */

/**
 * A Line Chart
 *
 * @extends module:common.Chart
 * @param {LineChartOptions|module:common~ChartOptions} [options]
 * @emits brush
 *
 * @example
 *
 * const sl = new line.LineChart({
 *     el: document.body
 * });
 * sl.setData([0,10,20,10,0,-10,-20,-10,0,10,20,10,0]);
 *
 */
export class LineChart extends common.Chart {

    init(options={}) {
        this.hidePoints = options.hidePoints;
        this.brush = options.brush ?? {};
        this.brush.type ??= 'data';
        if (this.brush.zoomType === undefined) {
            this.brush.zoomType = 'data';
        }
        this.brush.minPointerSpan ??= 4;
        this.brush.handleWidth ??= 6;
        this.segments = [];
        this._segmentEls = new Map();
        this._segmentFills = new Map();
        this._gcQueue = [];
        this._brushState = {};
    }

    /**
     * Set the horizontal segments for this data.  A segment is data clipped `rect` that can be
     * stylized independently to give special meaning to a data range.
     *
     * @param {Array<module:line~LineChartSegment>} segments
     * @param {object} [options]
     * @param {boolean} [options.render=true] - Set to false to prevent rendering immediately
     */
    setSegments(segments, options={}) {
        this.segments = segments;
        if (options.render !== false) {
            this.render();
        }
    }

    beforeSetElement(el) {
        if (this._brushListenerAborter) {
            this._brushListenerAborter.abort();
            this._brushListenerAborter = null;
        }
        el.classList.add('sc-linechart');
    }

    afterSetElement(el) {
        if (this._bgGradient) {
            this.removeGradient(this._bgGradient);
        }
        const fill = colorMod.parse(this.getColor());
        this._bgGradient = this.addGradient({
            type: 'linear',
            colors: [
                fill.adjustAlpha(-0.7).adjustLight(-0.2),
                fill.adjustAlpha(-0.14),
            ]
        });
        const areaClipId = `clip-${this.id}`;
        const lineClipId = `line-clip-${this.id}`;
        const markerLineClipId = `marker-line-clip-${this.id}`;
        const markerId = `marker-${this.id}`;
        const markerSize = 40; // Abstract units
        const defs = common.createSVG({
            name: 'defs',
            children: [{
                name: 'clipPath',
                id: lineClipId,
                children: [{
                    name: 'rect',
                    class: ['sc-line-clip']
                }]
            }, {
                name: 'clipPath',
                id: markerLineClipId,
                children: [{
                    name: 'rect',
                    class: ['sc-marker-line-clip']
                }]
            }, {
                name: 'clipPath',
                id: areaClipId,
                children: [{
                    name: 'path',
                    class: ['sc-data', 'sc-area']
                }]
            }, this.hidePoints ? undefined : {
                name: 'marker',
                id: markerId,
                class: 'sc-line-marker',
                attrs: {
                    markerUnits: 'userSpaceOnUse',
                    refX: markerSize / 2,
                    refY: markerSize / 2,
                    markerHeight: markerSize,
                    markerWidth: markerSize,
                },
                children: [{
                    name: 'circle',
                    class: 'sc-dot',
                    attrs: {
                        cx: markerSize / 2,
                        cy: markerSize / 2,
                    }
                }]
            }].filter(x => x)
        });
        this._backgroundEl = common.createSVG({
            name: 'g',
            class: 'sc-background',
            attrs: {
                'clip-path': `url(#${areaClipId})`,
            },
            children: [{
                name: 'rect',
                class: 'sc-visual-data-area',
                attrs: {
                    fill: `url(#${this._bgGradient.id})`,
                },
            }]
        });
        this._lineEl = common.createSVG({
            name: 'path',
            class: ['sc-data', 'sc-line', 'sc-visual-data-line'],
            attrs: {
                'clip-path': `url(#${lineClipId})`,
            }
        });
        const plotRegionChildren = [defs, this._backgroundEl, this._lineEl];
        if (!this.hidePoints) {
            this._markerLineEl = common.createSVG({
                name: 'path',
                class: ['sc-data', 'sc-line', 'sc-visual-data-line-markers'],
                attrs: {
                    'clip-path': `url(#${markerLineClipId})`,
                    'marker-start': `url(#${markerId})`,
                    'marker-mid': `url(#${markerId})`,
                    'marker-end': `url(#${markerId})`,
                }
            });
            plotRegionChildren.push(this._markerLineEl);
        } else {
            this._markerLineEl = undefined;
        }
        if (!this.brush.disabled) {
            const groupEl = common.createSVG({name: 'g', class: ['sc-brush']});
            const maskAttrs = {};
            if (this.brush.clipMask) {
                maskAttrs['clip-path'] = `url(#${areaClipId})`;
            }
            this._brushMaskEl = common.createSVG({
                name: 'rect',
                class: ['sc-brush-mask'],
                attrs: maskAttrs,
            });
            groupEl.append(this._brushMaskEl);
            if (!this.brush.passive) {
                this._brushHandleStartEl = common.createSVG({
                    name: 'rect',
                    class: ['sc-brush-handle', 'sc-brush-start']
                });
                this._brushHandleEndEl = common.createSVG({
                    name: 'rect',
                    class: ['sc-brush-handle', 'sc-brush-end']
                });
                groupEl.append(this._brushHandleStartEl, this._brushHandleEndEl);
                if (this._brushListenerAborter) {
                    throw new Error('internal error');
                }
                this._brushListenerAborter = new AbortController();
                const signal = this._brushListenerAborter.signal;
                el.addEventListener('pointerdown', this.onPointerDownForBrush.bind(this), {signal});
            } else {
                groupEl.classList.add('sc-passive');
            }
            plotRegionChildren.push(groupEl);
        }
        this._plotRegionEl.prepend(...plotRegionChildren);
        this._areaEl = defs.querySelector('path.sc-area');
    }

    doReset() {
        this._prevCoords = null;
        this._prevData = null;
        this._lineEl.removeAttribute('d');
        if (this._markerLineEl) {
            this._markerLineEl.removeAttribute('d');
        }
        this._areaEl.removeAttribute('d');
        for (const x of this._segmentEls.values()) {
            x.remove();
        }
        this._segmentEls.clear();
        for (const x of this._segmentFills.values()) {
            this.removeGradient(x.gradient);
        }
        this._segmentFills.clear();
    }

    adjustScale(state) {
        super.adjustScale(state);
        if (state.xMax === state.xMin) {
            state.xMin -= 0.5;
            state.xMax += 0.5;
        }
        if (state.yMax === state.yMin) {
            state.yMin -= 0.5;
            state.yMax += 0.5;
        }
    }

    doLayout(state) {
        const layouts = this._renderBeforeLayout(state);
        this._renderDoLayout(layouts);
        this._prevCoords = layouts.coords;
        this._prevData = state.renderData;
    }

    _renderBeforeLayout(state) {
        const data = state.renderData;
        const coords = data.map(o => [this.xValueToCoord(o.x), this.yValueToCoord(o.y)]);
        let forceLayout = false;
        if (!state.disableAnimation && this._prevCoords) {
            // We can use CSS to animate the transition but we have to use a little hack
            // because it only animates when the path has the same number (or more) points.
            if (this._prevCoords.length !== coords.length) {
                const identityIdx = data.length / 2 | 0;
                const identity = data[identityIdx];
                const prevIdentityIdx = this._prevData.findIndex(o =>
                    o.x === identity.x && o.y === identity.y);
                const ltr = prevIdentityIdx === -1 || identityIdx <= prevIdentityIdx;
                const prev = Array.from(this._prevCoords);
                if (ltr) {
                    while (prev.length > coords.length) {
                        prev.shift();
                    }
                    while (prev.length < coords.length) {
                        prev.push(prev[prev.length - 1]);
                    }
                } else {
                    while (prev.length > coords.length) {
                        prev.pop();
                    }
                    while (prev.length < coords.length) {
                        prev.unshift(prev[0]);
                    }
                }
                const pathLine = this.makePath(prev);
                this._lineEl.setAttribute('d', pathLine);
                if (this._markerLineEl) {
                    this._markerLineEl.setAttribute('d', pathLine);
                }
                this._areaEl.setAttribute('d', this.makePath(prev, {closed: true}));
                forceLayout = true;
            }
        }
        const segmentAdds = [];
        const segmentUpdates = [];
        const segmentRemoves = [];
        const gradientRemoves = [];
        if (this.segments.length || this._segmentEls.size || this._segmentFills.size) {
            const unclaimedSegmentEls = new Map(this._segmentEls);
            const unclaimedFills = new Map(this._segmentFills);
            const plot1ThirdX = this._plotWidth / 3 + this._plotBox[3];
            const plot3ThirdX = this._plotBox[1] - this._plotWidth / 3;
            for (let i = 0; i < this.segments.length; i++) {
                const s = this.segments[i];
                unclaimedSegmentEls.delete(s);
                const x = s.x != null ? this.xValueToCoord(s.x) : this._plotBox[3];
                const width = s.width != null ?
                    this.xValueScale(s.width) :
                    this._plotWidth - (x - this._plotBox[3]);
                let el = this._segmentEls.get(s);
                if (x >= this._plotBox[1] || x + width <= this._plotBox[3]) {
                    if (el) {
                        segmentUpdates.push({el, x: x + width / 2, width: 0});
                    }
                    continue;
                }
                const y = s.y != null ? this.yValueToCoord(s.y) : this._plotBox[0];
                const height = s.height != null ?
                    this.yValueScale(s.height) :
                    this._plotHeight - (y - this._plotBox[0]);
                if (y >= this._plotBox[2] || y + height <= this._plotBox[0]) {
                    if (el) {
                        segmentUpdates.push({el, y: y + height / 2, height: 0});
                    }
                    continue;
                }
                if (!el) {
                    const centerX = x + width / 2;
                    const xOfft = centerX >= plot3ThirdX ? width : centerX <= plot1ThirdX ? 0 : width / 2;
                    const constrainedX = Math.max(this._plotBox[3], Math.min(this._plotBox[1], x + xOfft));
                    const constrainedY = Math.max(this._plotBox[0], Math.min(this._plotBox[2], y));
                    const constrainedHeight = Math.max(0, Math.min(this._plotBox[2] - constrainedY, height));
                    el = common.createSVG({
                        name: 'rect',
                        class: ['sc-visual-data-segment'],
                        attrs: {
                            x: constrainedX,
                            y: constrainedY,
                            width: 0,
                            height: constrainedHeight,
                        }
                    });
                    this._segmentEls.set(s, el);
                    segmentAdds.push({el});
                    if (!state.disableAnimation && this._prevCoords) {
                        forceLayout = true;
                    }
                }
                let gradient;
                if (s.color) {
                    if (!this._segmentFills.has(s.color)) {
                        const fill = colorMod.parse(s.color);
                        gradient = this.addGradient((fill instanceof colorMod.Gradient) ? fill : {
                            type: 'linear',
                            colors: [
                                fill.adjustAlpha(-0.7).adjustLight(-0.2),
                                fill.adjustAlpha(-0.14),
                            ]
                        });
                        this._segmentFills.set(s.color, {gradient});
                    } else {
                        unclaimedFills.delete(s.color);
                        gradient = this._segmentFills.get(s.color).gradient;
                    }
                }
                segmentUpdates.push({el, x, y, width, height, gradient});
            }
            if (unclaimedSegmentEls.size) {
                for (const [k, el] of unclaimedSegmentEls) {
                    const x = Number(el.getAttribute('x'));
                    const width = Number(el.getAttribute('width'));
                    segmentRemoves.push({el, x: x + width / 2});
                    this._segmentEls.delete(k);
                }
            }
            if (unclaimedFills.size) {
                for (const [k, {gradient}] of unclaimedFills) {
                    this._segmentFills.delete(k);
                    gradientRemoves.push(gradient);
                }
            }
        }
        return {forceLayout, coords, segmentAdds, segmentUpdates, segmentRemoves, gradientRemoves};
    }

    _renderDoLayout({coords, forceLayout, segmentAdds, segmentUpdates, segmentRemoves, gradientRemoves}) {
        for (let i = 0; i < segmentAdds.length; i++) {
            this._backgroundEl.append(segmentAdds[i].el);
        }
        if (forceLayout) {
            this._plotRegionEl.clientWidth;
        }
        const linePath = this.makePath(coords);
        this._lineEl.setAttribute('d', linePath);
        if (this._markerLineEl) {
            this._markerLineEl.setAttribute('d', linePath);
        }
        this._areaEl.setAttribute('d', this.makePath(coords, {closed: true}));
        for (let i = 0; i < segmentUpdates.length; i++) {
            const o = segmentUpdates[i];
            const x = o.x ?? o.el.getAttribute('x');
            const y = o.y ?? o.el.getAttribute('y');
            const constrainedX = Math.max(this._plotBox[3], Math.min(this._plotBox[1], x));
            const constrainedY = Math.max(this._plotBox[0], Math.min(this._plotBox[2], y));
            if (o.x !== undefined) {
                o.el.setAttribute('x', constrainedX);
            }
            if (o.y !== undefined) {
                o.el.setAttribute('y', constrainedY);
            }
            if (o.width !== undefined) {
                const width = o.width - (constrainedX - x);
                o.el.setAttribute('width', Math.max(0, Math.min(this._plotBox[1] - constrainedX, width)));
            }
            if (o.height !== undefined) {
                const height = o.height - (constrainedY - y);
                o.el.setAttribute('height', Math.max(0, Math.min(this._plotBox[2] - constrainedY, height)));
            }
            if (o.gradient) {
                o.el.setAttribute('fill', `url(#${o.gradient.id})`);
            }
        }
        if (segmentRemoves.length) {
            for (const {el, x} of segmentRemoves) {
                el.setAttribute('x', x);
                el.setAttribute('width', 0);
            }
            this._gcQueue.push(
                [document.timeline.currentTime, () => segmentRemoves.forEach(({el}) => el.remove())]);
        }
        if (gradientRemoves.length) {
            this._gcQueue.push(
                [document.timeline.currentTime, () => gradientRemoves.forEach(x => this.removeGradient(x))]);
        }
        if (this._gcQueue.length) {
            this._schedGC();
        }
    }

    /**
     * Show the current brush
     */
    showBrush() {
        this._plotRegionEl.classList.add('sc-brush-visible');
    }

    /**
     * Hide the current brush
     */
    hideBrush() {
        this._plotRegionEl.classList.remove('sc-brush-visible');
    }

    /**
     * Set the brush parameters.  I.e. Mark a selection on the chart.
     *
     * @param {object} options
     * @param {number} [options.xValueStart] - x axis starting data value
     * @param {number} [options.xValueEnd] - x axis ending data value
     * @param {number} [options.xCoordStart] - x axis starting coordinate
     * @param {number} [options.xCoordEnd] - x axis ending coordinate
     */
    setBrush(options) {
        this._setBrush(options, 'api');
        if (this._brushState.active) {
            this.showBrush();
        } else {
            this.hideBrush();
        }
    }

    _setBrush(options, source) {
        if (this._setBrushState(options, source)) {
            const state = this._brushState;
            cancelAnimationFrame(state.updateBrushAnimFrame);
            if (state.active) {
                state.updateBrushAnimFrame = requestAnimationFrame(() => this._updateBrush());
            }
        }
    }

    _setBrushState(options, source) {
        if (!source) {
            throw new Error("missing source");
        }
        const state = this._brushState;
        const p = {
            a: state.active,
            vs: state.xValueStart,
            ve: state.xValueEnd,
            cs: state.xCoordStart,
            ce: state.xCoordEnd
        };
        if (options == null) {
            state.active = false;
            state.xValueStart = state.xValueEnd = null;
            state.xCoordStart = state.xCoordEnd = null;
        } else {
            const {xValueStart, xValueEnd, xCoordStart, xCoordEnd} = options;
            if (xValueStart != null) {
                state.xValueStart = xValueStart;
                state.xCoordStart = null;
            } else if (xCoordStart != null) {
                state.xCoordStart = xCoordStart;
                state.xValueStart = null;
            }
            if (xValueEnd != null) {
                state.xValueEnd = xValueEnd;
                state.xCoordEnd = null;
            } else if (xCoordEnd != null) {
                state.xCoordEnd = xCoordEnd;
                state.xValueEnd = null;
            }
            if ((state.xCoordStart == null && state.xValueStart == null) ||
                (state.xCoordEnd == null && state.xValueEnd == null)) {
                throw new Error('incomplete brush range');
            }
            state.active = true;
        }
        const changed = p.a !== state.active ||
                        p.vs !== state.xValueStart || p.ve !== state.xValueEnd ||
                        p.cs !== state.xCoordStart || p.ce !== state.xCoordEnd;
        if (changed) {
            const ev = new CustomEvent('brush', {
                detail: {
                    active: state.active,
                    livePointer: !!state.pointerEvent,
                    source,
                    chart: this,
                    xValueStart: state.xValueStart,
                    xValueEnd: state.xValueEnd,
                    xCoordStart: state.xCoordStart,
                    xCoordEnd: state.xCoordEnd,
                }
            });
            queueMicrotask(() => this.dispatchEvent(ev));
        }
        return changed;
    }

    onPointerDownForBrush(ev) {
        if (this._brushState.pointerEvent) {
            return;
        }
        const chartRect = this.el.getBoundingClientRect();
        const chartOffsets = [chartRect.x + scrollX, chartRect.y + scrollY];
        const xInitial = (ev.pageX - chartOffsets[0]) * this.devicePixelRatio;
        const yInitial = (ev.pageY - chartOffsets[1]) * this.devicePixelRatio;
        let xMoved = xInitial;
        let yMoved = yInitial;
        if (xInitial < this._plotBox[3] || xInitial > this._plotBox[1] ||
            yInitial < this._plotBox[0] || yInitial > this._plotBox[2]) {
            return;
        }
        ev.preventDefault();
        const pointerId = ev.pointerId;
        const pointerAborter = new AbortController();
        const signal = pointerAborter.signal;
        const suspendedTooltips = [];
        this.el.classList.add('sc-brushing');
        let handle;
        let isNew;
        if (ev.target.classList.contains('sc-brush-mask')) {
            this.el.classList.add('sc-moving');
            handle = '*';
        } else {
            this.el.classList.add('sc-sizing');
            if (ev.target.classList.contains('sc-brush-start')) {
                handle = 'start';
            } else {
                handle = 'end';
                isNew = !ev.target.classList.contains('sc-brush-end');
            }
        }
        const charts = this.brush.shared ?
            this.getAllCharts().filter(x => x.brush && x.brush.shared) :
            [this];
        for (const chart of charts) {
            const s = chart._brushState;
            if (s.pointerEvent) {
                console.error("Internal Error: Unexpected pointer event on chart brush state");
                continue;
            }
            s.pointerEvent = ev;
            s.interacting = false;
            const init = {};
            if (isNew) {
                if (chart.brush.type === 'data') {
                    init.xValueStart = chart.xCoordToValue(xInitial);
                } else if (chart.brush.type === 'visual') {
                    init.xCoordStart = xInitial;
                } else {
                    throw new Error('invalid brush type');
                }
            }
            // To handle smooth brushing during live data updates, convert the active handle(s) to
            // visual coordinate schemes.  The underlying brush type is still honored once the brush
            // finishes or for unaffected handles.
            if (handle === 'end') {
                init.xCoordEnd = xInitial;
            } else if (handle === 'start') {
                init.xCoordStart = xInitial;
            } else if (handle === '*') {
                init.xCoordStart = s.xCoordStart ?? chart.xValueToCoord(s.xValueStart);
                init.xCoordEnd = s.xCoordEnd ?? chart.xValueToCoord(s.xValueEnd);
            }
            chart._setBrush(init, 'pointer');
            chart.showBrush();
        }
        signal.addEventListener('abort', ev => {
            this.el.classList.remove('sc-brushing', 'sc-sizing', 'sc-moving');
            const reset = signal.reason !== 'pointerup' || !this._brushState.interacting;
            for (const chart of charts) {
                const s = chart._brushState;
                s.pointerEvent = null;
                if (reset) {
                    chart.hideBrush();
                    chart._setBrush(null, 'pointer');
                    if (chart.brush.zoomType !== null) {
                        chart._setZoom(null, 'brush');
                    }
                } else {
                    // Convert coordinate scheme to users preference
                    const brush = {};
                    if (chart.brush.type === 'data') {
                        if (chart.brush.snap) {
                            brush.xValueStart = s.xValueStart != null ?
                                chart.findNearestFromXValue(s.xValueStart)?.x :
                                chart.findNearestFromXCoord(s.xCoordStart)?.x;
                            brush.xValueEnd = s.xValueEnd != null ?
                                chart.findNearestFromXValue(s.xValueEnd)?.x :
                                chart.findNearestFromXCoord(s.xCoordEnd)?.x;
                        } else {
                            brush.xValueStart = s.xValueStart ?? chart.xCoordToValue(s.xCoordStart);
                            brush.xValueEnd = s.xValueEnd ?? chart.xCoordToValue(s.xCoordEnd);
                        }
                    } else {
                        brush.xCoordStart = s.xCoordStart ?? chart.xValueToCoord(s.xValueStart);
                        brush.xCoordEnd = s.xCoordEnd ?? chart.xValueToCoord(s.xValueEnd);
                    }
                    chart._setBrush(brush, 'pointer');
                    if (chart.brush.zoomType !== null) {
                        chart.hideBrush();
                        chart.zoomToBrush();
                    }
                }
            }
            for (const x of suspendedTooltips) {
                this._resumeTooltipView(x);
            }
        });
        addEventListener('pointercancel', ev => {
            if (ev.pointerId === pointerId) {
                pointerAborter.abort('pointercancel');
            }
        }, {signal});
        addEventListener('pointerup', ev => {
            if (ev.pointerId !== pointerId) {
                return;
            }
            pointerAborter.abort('pointerup');
        }, {signal});
        addEventListener('pointermove', ev => {
            if (ev.pointerId !== pointerId) {
                return;
            }
            const xCoord = (ev.pageX - chartOffsets[0]) * this.devicePixelRatio;
            const yCoord = (ev.pageY - chartOffsets[1]) * this.devicePixelRatio;
            const xDelta = xCoord - xMoved;
            xMoved = xCoord;
            yMoved = yCoord;
            if (!this._brushState.interacting) {
                const distance = Math.hypot(xMoved - xInitial, yMoved - yInitial);
                this._brushState.interacting = distance > this.brush.minPointerSpan * this.devicePixelRatio;
                if (this._brushState.interacting && !this.brush.showTooltip) {
                    const root = this.parent ?? this;
                    for (const view of root._tooltipViews) {
                        if (view.options.pointerEvents) {
                            this._suspendTooltipView(view, 'brush');
                            suspendedTooltips.push(view);
                        }
                    }
                }
            }
            for (let i = 0; i < charts.length; i++) {
                const chart = charts[i];
                const state = chart._brushState;
                const move = {};
                if (handle === '*') {
                    let x1 = state.xCoordStart;
                    let x2 = state.xCoordEnd;
                    if (x1 > x2) {
                        ({0: x2, 1: x1} = [x1, x2]);
                    }
                    let d = xDelta;
                    if (d < 0) {
                        if (x1 + d < chart._plotBox[3]) {
                            d = chart._plotBox[3] - x1;
                        }
                    } else if (x2 + d > chart._plotBox[1]) {
                        d = chart._plotBox[1] - x2;
                    }
                    move.xCoordStart = state.xCoordStart + d;
                    move.xCoordEnd = state.xCoordEnd + d;
                } else {
                    const boundXCoord = Math.max(chart._plotBox[3], Math.min(chart._plotBox[1], xCoord));
                    if (handle === 'start') {
                        move.xCoordStart = boundXCoord;
                        if (state.xCoordEnd != null) {
                            move.xCoordEnd = state.xCoordEnd;
                        } else {
                            move.xValueEnd = state.xValueEnd;
                        }
                    } else {
                        move.xCoordEnd = boundXCoord;
                        if (state.xCoordStart != null) {
                            move.xCoordStart = state.xCoordStart;
                        } else {
                            move.xValueStart = state.xValueStart;
                        }
                    }
                }
                if (chart.brush.snap) {
                    const xValueStart = move.xCoordStart != null ?
                        chart.findNearestFromXCoord(move.xCoordStart)?.x :
                        chart.findNearestFromXValue(move.xValueStart)?.x;
                    const xValueEnd = move.xCoordEnd != null ?
                        chart.findNearestFromXCoord(move.xCoordEnd)?.x :
                        chart.findNearestFromXValue(move.xValueEnd)?.x;
                    if (!Number.isFinite(xValueStart) || !Number.isFinite(xValueEnd)) {
                        console.warn('brush is invalid after snap (possibly missing/bad data)');
                        continue;
                    }
                    if (move.xCoordStart != null) {
                        move.xCoordStart = chart.xValueToCoord(xValueStart);
                    } else if (move.xValueStart != null) {
                        move.xValueStart = xValueStart;
                    }
                    if (move.xCoordEnd != null) {
                        move.xCoordEnd = chart.xValueToCoord(xValueEnd);
                    } else if (move.xValueEnd != null) {
                        move.xValueEnd = xValueEnd;
                    }
                }
                chart._setBrush(move, 'pointer');
            }
        }, {signal});
    }

    _updateBrush() {
        const state = this._brushState;
        let x1 = state.xCoordStart ??
            (state.xValueStart != null ? this.xValueToCoord(state.xValueStart) : null);
        let x2 = state.xCoordEnd ??
            (state.xValueEnd != null ? this.xValueToCoord(state.xValueEnd) : null);
        if (this.brush.snap && x1 != null && x2 != null) {
            const snapValueStart = this.findNearestFromXCoord(x1)?.x;
            const snapValueEnd = this.findNearestFromXCoord(x2)?.x;
            const snapCoordStart = snapValueStart != null ? this.xValueToCoord(snapValueStart) : null;
            const snapCoordEnd = snapValueEnd != null ? this.xValueToCoord(snapValueEnd) : null;
            let snapped;
            if (!Number.isFinite(snapCoordStart) || !Number.isFinite(snapCoordEnd)) {
                return;  // unlikely
            }
            if (snapCoordStart !== x1) {
                snapped = true;
            }
            if (snapCoordEnd !== x2) {
                snapped = true;
            }
            x1 = snapCoordStart;
            x2 = snapCoordEnd;
            if (snapped) {
                const brush = {};
                if (state.xCoordStart != null) {
                    brush.xCoordStart = snapCoordStart;
                } else if (state.xValueStart != null) {
                    brush.xValueStart = snapValueStart;
                }
                if (state.xCoordEnd != null) {
                    brush.xCoordEnd = snapCoordEnd;
                } else if (state.xValueEnd != null) {
                    brush.xValueEnd = snapValueEnd;
                }
                this._setBrushState(brush, 'snap');
            }
        }
        if (!Number.isFinite(x1) || !Number.isFinite(x2)) {
            return;
        }
        const reversed = x1 > x2;
        if (reversed) {
            ({0: x2, 1: x1} = [x1, x2]);
        }
        if (x1 < this._plotBox[3]) {
            x1 = this._plotBox[3];
        } else if (x1 > this._plotBox[1]) {
            x1 = this._plotBox[1];
        }
        if (x2 > this._plotBox[1]) {
            x2 = this._plotBox[1];
        } else if (x2 < this._plotBox[3]) {
            x2 = this._plotBox[3];
        }
        const top = this._plotBox[0];
        const height = this._plotBox[2] - top;
        const handleWidth = Math.max(1, Math.min(this.brush.handleWidth, x2 - x1));
        this._brushMaskEl.setAttribute('height', height);
        this._brushMaskEl.setAttribute('width', x2 - x1);
        this._brushMaskEl.setAttribute('y', top);
        this._brushMaskEl.setAttribute('x', x1);
        if (!this.brush.passive) {
            this._brushHandleStartEl.setAttribute('height', height);
            this._brushHandleEndEl.setAttribute('height', height);
            this._brushHandleStartEl.setAttribute('width', handleWidth);
            this._brushHandleEndEl.setAttribute('width', handleWidth);
            this._brushHandleStartEl.setAttribute('y', top);
            this._brushHandleEndEl.setAttribute('y', top);
            this._brushHandleStartEl.setAttribute('x', !reversed ? x1 : x2 - handleWidth);
            this._brushHandleEndEl.setAttribute('x', !reversed ? x2 - handleWidth : x1);
        }
    }

    /**
     * Zoom to the current brush range
     */
    zoomToBrush() {
        const bs = this._brushState;
        let x1 = bs.xCoordStart ?? (bs.xValueStart != null ? this.xValueToCoord(bs.xValueStart) : null);
        let x2 = bs.xCoordEnd ?? (bs.xValueEnd != null ? this.xValueToCoord(bs.xValueEnd) : null);
        if (!Number.isFinite(x1) || !Number.isFinite(x2)) {
            throw new Error('no valid brush to zoom to');
        }
        if (x1 > x2) {
            ({0: x2, 1: x1} = [x1, x2]);
        }
        const zoomType = this.brush.zoomType;
        const zoom = {};
        if (zoomType === 'data') {
            zoom.xValueRange = [this.xCoordToValue(x1), this.xCoordToValue(x2)];
        } else if (zoomType === 'visual') {
            let scale = 1;
            const translate = [0, 0];
            if (this._zoomState.active) {
                if (this._zoomState.scale) {
                    scale = this._zoomState.scale;
                }
                if (this._zoomState.translate) {
                    ({0: translate[0], 1: translate[1]} = this._zoomState.translate);
                }
            }
            // Translate is always in pre-scaled coordinates..
            translate[0] += (x1 - this._plotBox[3]) / scale;
            scale *= this._plotWidth / (x2 - x1);
            zoom.scale = scale;
            zoom.translate = translate;
        } else {
            throw new TypeError("invalid brush type");
        }
        this._setZoom(zoom, 'brush');
    }

    afterRender(...args) {
        super.afterRender(...args);
        if (this._brushState.active) {
            this._updateBrush();
        }
    }

    adjustSize(...args) {
        super.adjustSize(...args);
        if (this._brushState.active) {
            this._updateBrush();
        }
    }

    _schedGC() {
        if (this._gcTimeout) {
            return;
        }
        this._gcTimeout = setTimeout(() => {
            common.requestIdle(() => {
                this._gcTimeout = null;
                this._gc();
            });
        }, 1100);
    }

    _gc() {
        const animDur = common.getStyleValue(this.el, '--transition-duration', 'time') || 0;
        const expiration = document.timeline.currentTime - animDur - 100;
        for (const [ts, cb] of Array.from(this._gcQueue)) {
            if (ts > expiration) {
                break;
            }
            this._gcQueue.shift();
            try {
                cb();
            } catch(e) {
                console.error('Garbage collection error:', e);
            }
        }
        if (this._gcQueue.length) {
            setTimeout(() => this._schedGC(), this._gcQueue[0][0] - expiration);
        }
    }
}
