import type { CircuitSpec, GenerationPlan, PlannedPart } from './types.js';

/**
 * 固定拓扑：Type-C 5V → TP4056 线性充电 → 锂电；电池经 NE555 无稳态振荡驱动呼吸灯。
 * 承诺范围以外的电路不做自动改造，只在 validateSpec 处拒绝。
 *
 * 引脚映射约定：
 * - 键优先匹配 pinName（忽略大小写）；
 * - `#1`/`#2` 这类键按引脚号兜底，用于电阻、电容、接插件这类引脚无名字的器件。
 */
export function buildPlan(spec: CircuitSpec): GenerationPlan {
  const parts: PlannedPart[] = [
    {
      key: 'typec',
      search: 'TYPE-C',
      designator: 'J1',
      value: 'TYPE-C-16P',
      footprintHint: 'TYPE-C',
      netByPin: { VBUS: 'VBUS', GND: 'GND', CC1: 'CC1', CC2: 'CC2', EH: 'GND', '#1': 'VBUS', '#2': 'GND' },
      maxPins: 30,
    },
    {
      key: 'r_cc1',
      search: 'RES 5.1K 0603',
      designator: 'R6',
      value: '5.1k',
      netByPin: { '#1': 'CC1', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'r_cc2',
      search: 'RES 5.1K 0603',
      designator: 'R7',
      value: '5.1k',
      netByPin: { '#1': 'CC2', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'charger',
      search: 'TP4056',
      designator: 'U1',
      value: 'TP4056',
      footprintHint: 'ESOP-8',
      netByPin: {
        VCC: 'VBUS',
        CE: 'VBUS',
        GND: 'GND',
        TEMP: 'GND',
        PROG: 'PROG',
        BAT: 'BAT+',
        CHRG: 'CHRG_LED',
        STDBY: 'STDBY_LED',
        EP: 'GND',
      },
      maxPins: 9,
    },
    {
      key: 'r_prog',
      search: 'RES 1.2K 0603',
      designator: 'R1',
      value: '1.2k',
      netByPin: { '#1': 'PROG', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'r_chrg',
      search: 'RES 1K 0603',
      designator: 'R2',
      value: '1k',
      netByPin: { '#1': 'VBUS', '#2': 'CHRG_A' },
      maxPins: 2,
    },
    {
      key: 'led_chrg',
      search: 'LED 0603',
      designator: 'D1',
      value: 'RED-0603',
      netByPin: { A: 'CHRG_A', K: 'CHRG_LED', '#1': 'CHRG_A', '#2': 'CHRG_LED' },
      maxPins: 2,
    },
    {
      key: 'battery',
      search: 'BATTERY CONNECTOR 2P',
      designator: 'BT1',
      value: 'BAT-2P',
      netByPin: { '#1': 'BAT+', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'r_a',
      search: 'RES 100K 0603',
      designator: 'R3',
      value: '100k',
      netByPin: { '#1': 'BAT+', '#2': 'DIS' },
      maxPins: 2,
    },
    {
      key: 'r_b',
      search: 'RES 47K 0603',
      designator: 'R4',
      value: '47k',
      netByPin: { '#1': 'DIS', '#2': 'TIM' },
      maxPins: 2,
    },
    {
      key: 'c_hy',
      search: 'CAP 10UF 0603',
      designator: 'C1',
      value: '10uF',
      netByPin: { '#1': 'BAT+', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'timer',
      search: 'NE555',
      designator: 'U2',
      value: 'NE555',
      footprintHint: 'SOP-8',
      netByPin: {
        VCC: 'BAT+',
        GND: 'GND',
        RESET: 'BAT+',
        TRIG: 'TIM',
        THRES: 'TIM',
        DISCH: 'DIS',
        CONT: 'CONT',
        OUT: 'OUT',
        '#1': 'GND',
        '#2': 'TIM',
        '#3': 'OUT',
        '#4': 'BAT+',
        '#5': 'CONT',
        '#6': 'TIM',
        '#7': 'DIS',
        '#8': 'BAT+',
      },
      maxPins: 8,
    },
    {
      key: 'c_ctl',
      search: 'CAP 100NF 0603',
      designator: 'C2',
      value: '100nF',
      netByPin: { '#1': 'CONT', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'c_tim',
      search: 'CAP 10UF 0603',
      designator: 'C3',
      value: '10uF',
      netByPin: { '#1': 'TIM', '#2': 'GND' },
      maxPins: 2,
    },
    {
      key: 'r_led',
      search: 'RES 1K 0603',
      designator: 'R5',
      value: '1k',
      netByPin: { '#1': 'OUT', '#2': 'LED_A' },
      maxPins: 2,
    },
    {
      key: 'led_breath',
      search: 'LED 0603',
      designator: 'D2',
      value: 'BLUE-0603',
      netByPin: { A: 'LED_A', K: 'GND', '#1': 'LED_A', '#2': 'GND' },
      maxPins: 2,
    },
  ];

  const nets = new Set<string>();
  for (const part of parts) {
    for (const net of Object.values(part.netByPin)) nets.add(net);
  }

  return { spec, parts, nets: [...nets].sort() };
}
