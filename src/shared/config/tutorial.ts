export interface TutorialStepDef {
  step: number;
  title: string;
  hint: string;
}

export const TUTORIAL_STEPS: TutorialStepDef[] = [
  {
    step: 0,
    title: '① 出海探索',
    hint: '点击「准备出海」进入海域，远方亮光处物资越丰富。'
  },
  {
    step: 1,
    title: '② 移动与打捞',
    hint: '拖动摇杆（或 WASD）航行，点击「抛钩」抓取漂浮物或下潜拾取深海物资。'
  },
  {
    step: 2,
    title: '③ 回到回归点撤离',
    hint: '背包快满或风暴预警时，沿顶部罗盘驶回绿色信标圈内读条撤离。'
  },
  {
    step: 3,
    title: '④ 扩建庇护所',
    hint: '打开「建造」，用浮木扩建木筏边缘，并放置集露净水器保障淡水补给。'
  },
  {
    step: 4,
    title: '⑤ 合作与生存',
    hint: '留意左上角饥渴/饱食，并可用 6 位房间码邀请伙伴共建庇护所！'
  }
];
