import type { TutorialStep } from '../types.ts';

export interface TutorialStepView {
  title: string;
  objective: string;
  hint: string;
}

/**
 * Display data for the explicit first-run tutorial state machine. The authoritative
 * transitions live in the server core (TutorialEvent handlers), never in this table.
 */
export const TUTORIAL_STEP_VIEWS: Record<TutorialStep, TutorialStepView> = {
  AWAIT_LAUNCH: {
    title: '① 出海探索',
    objective: '点击「出海搜打撤」驶向大海，打捞第一份物资。',
    hint: 'WASD / 方向键移动或航行，Shift 疾跑。'
  },
  AWAIT_FIRST_SALVAGE: {
    title: '② 打捞第一份物资',
    objective: '点右下「打捞钩」选中，再点海面精确投放；手机端再点一次「智能打捞」可自动瞄准。',
    hint: '范围约 4.2 米；点「取消打捞」/ 右键 / Esc 可取消打捞；深海物资需按住 C 下潜。'
  },
  AWAIT_RETURN: {
    title: '③ 回回归点撤离',
    objective: '驾驶回到绿色回归点，在船上按住 R 5 秒完成撤离。',
    hint: '松开 R、离开圈内、下潜或受击都会取消读条。'
  },
  AWAIT_PURIFIER: {
    title: '④ 建造集露净水器',
    objective: '打开「扩建/建造」放置集露净水器（浮木板×2、聚酯瓶捆×3）。',
    hint: '聚酯瓶捆的缺口需要出海打捞补齐。'
  },
  AWAIT_FIRST_WATER: {
    title: '⑤ 启动并收取第一份淡水',
    objective: '按住「启动」0.8 秒让净水器运行，约 26 秒后收取一份淡水。',
    hint: '运行中可随时收取，积存上限 10 份。'
  },
  COMPLETE: {
    title: '首局完成',
    objective: '继续出海打捞、扩建庇护所，或用整备工坊升级钩爪。',
    hint: '教学保护已结束，正常搜打撤规则生效。'
  }
};

export const TUTORIAL_ORDER: TutorialStep[] = [
  'AWAIT_LAUNCH',
  'AWAIT_FIRST_SALVAGE',
  'AWAIT_RETURN',
  'AWAIT_PURIFIER',
  'AWAIT_FIRST_WATER',
  'COMPLETE'
];
