"use client";

import { useId } from "react";

export type DotAreaPoint = {
  label: string;
  value: number;
};

type DotAreaChartProps = {
  points: DotAreaPoint[];
  accentIndex?: number;
  ariaLabel: string;
  height?: number;
};

function compactNumber(value: number) {
  return Number(value.toFixed(2));
}

export default function DotAreaChart({
  points,
  accentIndex = -1,
  ariaLabel,
  height = 158,
}: DotAreaChartProps) {
  const rawId = useId();
  const gradientId = `dot-area-${rawId.replace(/:/g, "")}`;
  const width = 380;
  const plot = { left: 10, right: 10, top: 14, bottom: 30 };
  const plotWidth = width - plot.left - plot.right;
  const plotHeight = height - plot.top - plot.bottom;

  const geometry = (() => {
    const safePoints = points.length > 0 ? points : [{ label: "—", value: 0 }];
    const values = safePoints.map((point) => Number(point.value) || 0);
    const min = Math.min(0, ...values);
    const max = Math.max(1, ...values);
    const range = Math.max(1, max - min);
    const x = (index: number) => safePoints.length === 1
      ? plot.left + plotWidth / 2
      : plot.left + (index / (safePoints.length - 1)) * plotWidth;
    const y = (value: number) => plot.top + ((max - value) / range) * plotHeight;
    const mapped = safePoints.map((point, index) => ({
      ...point,
      value: Number(point.value) || 0,
      x: x(index),
      y: y(Number(point.value) || 0),
    }));
    const linePath = mapped.map((point, index) => `${index === 0 ? "M" : "L"}${compactNumber(point.x)} ${compactNumber(point.y)}`).join(" ");
    const baseline = y(0);
    const first = mapped[0];
    const last = mapped[mapped.length - 1];
    const areaPath = `${linePath} L${compactNumber(last.x)} ${compactNumber(baseline)} L${compactNumber(first.x)} ${compactNumber(baseline)} Z`;

    return { mapped, linePath, areaPath, baseline, top: y(max), mid: y((max + min) / 2) };
  })();

  return (
    <div style={{ width: "100%", minWidth: 0 }} role="img" aria-label={ariaLabel}>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden="true" style={{ display: "block", overflow: "visible" }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#15803d" stopOpacity=".28" />
            <stop offset="100%" stopColor="#15803d" stopOpacity=".025" />
          </linearGradient>
        </defs>

        <line x1={plot.left} y1={geometry.top} x2={width - plot.right} y2={geometry.top} stroke="#e5eee8" strokeWidth="1" strokeDasharray="3 7" />
        <line x1={plot.left} y1={geometry.mid} x2={width - plot.right} y2={geometry.mid} stroke="#e5eee8" strokeWidth="1" strokeDasharray="3 7" />
        <line x1={plot.left} y1={geometry.baseline} x2={width - plot.right} y2={geometry.baseline} stroke="#cbded1" strokeWidth="1.4" />
        <path d={geometry.areaPath} fill={`url(#${gradientId})`} />
        <path d={geometry.linePath} fill="none" stroke="#16834c" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity=".58" />

        {geometry.mapped.map((point, index) => {
          const selected = index === accentIndex;
          return (
            <circle
              key={`${point.label}-${index}`}
              cx={point.x}
              cy={point.y}
              r={selected ? 7.5 : 5.5}
              fill={selected ? "#e07b1a" : "#16834c"}
              stroke="#fff"
              strokeWidth={selected ? 3.5 : 3}
            />
          );
        })}

        {geometry.mapped.map((point, index) => (
          <text
            key={`label-${point.label}-${index}`}
            x={point.x}
            y={height - 7}
            textAnchor="middle"
            fill="#718277"
            fontFamily="Arial, Helvetica, sans-serif"
            fontSize={geometry.mapped.length > 7 ? 8.5 : 10}
            fontWeight="700"
          >
            {point.label}
          </text>
        ))}
      </svg>
    </div>
  );
}
