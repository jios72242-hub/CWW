import type { BuildingKind, ItemStack, NpcId } from '../types.ts';

export interface NpcDef {
  id: NpcId;
  name: string;
  title: string;
  icon: string;
  color: string;
  intro: string;
}

export const NPC_DEFS: Record<NpcId, NpcDef> = {
  lao_sui: {
    id: 'lao_sui',
    name: '老隋',
    title: '老渔民',
    icon: '🎣',
    color: '#0e7490',
    intro: '在海上漂了四十年的老渔民，最懂鱼群和风向。'
  },
  tao_shen: {
    id: 'tao_shen',
    name: '陶婶',
    title: '流动小贩',
    icon: '🧺',
    color: '#b45309',
    intro: '划着小舢板兜售杂货的婶子，嘴上不饶人，货倒是齐全。'
  },
  cen_jie: {
    id: 'cen_jie',
    name: '岑姐',
    title: '黑市掮客',
    icon: '🕶️',
    color: '#6d28d9',
    intro: '专做来路不明生意的掮客，密封箱里可能是宝贝，也可能是螃蟹。'
  },
  a_wei: {
    id: 'a_wei',
    name: '阿蔚',
    title: '轮机工程师',
    icon: '🔧',
    color: '#0f766e',
    intro: '满手机油的年轻工程师，能把废铜烂铁接成电网。'
  }
};

export const NPC_EVENT_CONFIG = {
  /** First offer arrives this long after the shelter loads. */
  firstDelaySec: 45,
  /** Random delay between offers. */
  intervalMinSec: 70,
  intervalMaxSec: 115,
  /** An ignored offer leaves after this long. */
  activeDurationSec: 90
} as const;

export interface NpcOptionDef {
  id: string;
  label: string;
  /** Short item/price line shown under the label. */
  hint?: string;
  cost?: ItemStack[];
  rewardItems?: ItemStack[];
  /** Battery charge granted on success. */
  powerCharge?: number;
  /** Positive heals, negative hurts; clamped to 1 HP. */
  hpDelta?: number;
  /** 0..1; omitted means guaranteed. */
  successChance?: number;
  failHp?: number;
  failItems?: ItemStack[];
  resultText: string;
  failText?: string;
}

export interface NpcEventDef {
  id: string;
  npc: NpcId;
  title: string;
  text: string;
  weight: number;
  /** Only comes by while the storage holds what the first option asks for. */
  onlyWithGoods?: boolean;
  options: NpcOptionDef[];
}

const decline = (text: string): NpcOptionDef => ({
  id: 'decline',
  label: '婉拒',
  hint: '不消耗物资',
  resultText: text
});

export const NPC_EVENTS: readonly NpcEventDef[] = [
  {
    id: 'sui_fish',
    npc: 'lao_sui',
    title: '老隋的鱼获课',
    text: '「后生，给我 6 条鲜鱼，我教你两手修船的门道。鱼要活的，别拿咸鱼糊弄我。」',
    weight: 10,
    options: [
      {
        id: 'accept',
        label: '交 6 条鲜鱼',
        hint: '鲜鱼×6 → 锈蚀合金×5 + 鱼干×2',
        cost: [{ itemId: 'raw_fish', qty: 6 }],
        rewardItems: [
          { itemId: 'scrap_alloy', qty: 5 },
          { itemId: 'dried_fish', qty: 2 }
        ],
        resultText: '老隋眯着眼把鱼收进舱，丢给你一捆合金和两串鱼干：「下次别把船开进鲨鱼窝。」'
      },
      decline('老隋摆摆手：「没鱼就下次再说，别耽误我补网。」')
    ]
  },
  {
    id: 'sui_storm',
    npc: 'lao_sui',
    title: '老隋的防风课',
    text: '「今晚浪头不对。拿 10 块浮木来，我帮你把外圈甲板再勒一道。」',
    weight: 8,
    options: [
      {
        id: 'accept',
        label: '交 10 块浮木',
        hint: '浮木×10 → 铜线圈×2 + 电网+20%',
        cost: [{ itemId: 'driftwood', qty: 10 }],
        rewardItems: [{ itemId: 'copper_coil', qty: 2 }],
        powerCharge: 20,
        resultText: '老隋把浮木劈成楔子，叮叮当当敲了半小时。临走前顺手把一根铜线接进了电池。'
      },
      decline('老隋嘟囔着「年轻人不怕浪」走开了。')
    ]
  },
  {
    id: 'tao_crate',
    npc: 'tao_shen',
    title: '陶婶的密封箱',
    text: '「小老板，12 块浮木换一个没拆封的黄箱子，赌不赌？我陶婶从不骗人……大概。」',
    weight: 9,
    options: [
      {
        id: 'accept',
        label: '交 12 块浮木',
        hint: '浮木×12 → 未鉴定密封箱×1',
        cost: [{ itemId: 'driftwood', qty: 12 }],
        rewardItems: [{ itemId: 'sealed_crate', qty: 1 }],
        resultText: '陶婶把黄箱子往你脚边一推，顺手顺走了你两块浮木：「多的算跑腿费。」'
      },
      decline('陶婶翻了个白眼，划着小舢板去找下一家。')
    ]
  },
  {
    id: 'tao_water',
    npc: 'tao_shen',
    title: '陶婶的菜篮子',
    text: '「4 把海蔬换 3 袋淡水，再送你两条鱼干。别问水是哪来的，问就是雨水。」',
    weight: 8,
    options: [
      {
        id: 'accept',
        label: '交 4 把海蔬',
        hint: '海蔬×4 → 淡水×3 + 鱼干×2',
        cost: [{ itemId: 'sea_greens', qty: 4 }],
        rewardItems: [
          { itemId: 'water_pouch', qty: 3 },
          { itemId: 'dried_fish', qty: 2 }
        ],
        resultText: '陶婶把水袋和鱼干塞进你怀里，菜篮子一扣：「合作愉快，下次多带点海蔬。」'
      },
      decline('陶婶「啧」了一声，把水袋往身后藏了藏。')
    ]
  },
  {
    id: 'cen_risk',
    npc: 'cen_jie',
    title: '岑姐的盲盒生意',
    text: '「3 个铜线圈，换一个来路不明的密封箱。七成是宝贝，三成……夹手。敢不敢？」',
    weight: 9,
    options: [
      {
        id: 'accept',
        label: '赌一把（70% 成功）',
        hint: '铜线圈×3 → 密封箱×1 + 潮汐芯片×1（失败扣 6 HP）',
        cost: [{ itemId: 'copper_coil', qty: 3 }],
        successChance: 0.7,
        rewardItems: [
          { itemId: 'sealed_crate', qty: 1 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        failHp: 6,
        resultText: '岑姐吹了声口哨：「运气不错。」你抱着密封箱和芯片，觉得她的笑有点危险。'
      },
      decline('岑姐耸耸肩：「怂点好，活得久。」')
    ]
  },
  {
    id: 'cen_chart',
    npc: 'cen_jie',
    title: '岑姐的航线图',
    text: '「2 块钛合金框架，换一张海盗巡逻图。别问我从哪弄来的，问就是捡的。」',
    weight: 7,
    options: [
      {
        id: 'accept',
        label: '交 2 块钛合金',
        hint: '钛合金×2 → 潮汐芯片×2 + 电网+30%',
        cost: [{ itemId: 'titanium_frame', qty: 2 }],
        rewardItems: [{ itemId: 'blueprint_chip', qty: 2 }],
        powerCharge: 30,
        resultText: '岑姐展开一张被海水泡皱的航线图，指尖在几个红圈上点了点：「这几条线，最近别走。」'
      },
      decline('岑姐把图卷起来：「行，等你被围了再来找我。」')
    ]
  },
  {
    id: 'wei_overclock',
    npc: 'a_wei',
    title: '阿蔚的超频改装',
    text: '「3 个铜线圈，我帮你把发电机超频一次。别担心，烧了算我的……大概。」',
    weight: 9,
    options: [
      {
        id: 'accept',
        label: '交 3 个铜线圈',
        hint: '铜线圈×3 → 电网充满',
        cost: [{ itemId: 'copper_coil', qty: 3 }],
        powerCharge: 100,
        resultText: '阿蔚拧上最后一个线圈，电池表瞬间打满：「看，这就叫技术。」'
      },
      decline('阿蔚摊手：「行吧，等你想通了再来。」')
    ]
  },
  {
    id: 'wei_radar',
    npc: 'a_wei',
    title: '阿蔚的雷达图纸',
    text: '「1 块潮汐芯片，换一套锅盖雷达的升级件。雾天出海，你会感谢我的。」',
    weight: 7,
    options: [
      {
        id: 'accept',
        label: '交 1 块潮汐芯片',
        hint: '潮汐芯片×1 → 锈蚀合金×5 + 钛合金×1 + 电网+40%',
        cost: [{ itemId: 'blueprint_chip', qty: 1 }],
        rewardItems: [
          { itemId: 'scrap_alloy', qty: 5 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        powerCharge: 40,
        resultText: '阿蔚从工具箱底翻出一包零件：「锅盖别扔，换个线圈还能再战。」'
      },
      decline('阿蔚把图纸塞回口袋：「雾里别撞上我就行。」')
    ]
  },
  {
    id: 'tao_pearl',
    npc: 'tao_shen',
    title: '陶婶的珍珠串',
    text: '「哟，真珍珠！给我 4 颗穿条项链，两个铜线圈外加三块合金，你不亏。」',
    weight: 8,
    onlyWithGoods: true,
    options: [
      {
        id: 'accept',
        label: '交 4 颗珍珠',
        hint: '珍珠×4 → 铜线圈×2 + 锈蚀合金×3',
        cost: [{ itemId: 'pearl', qty: 4 }],
        rewardItems: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'scrap_alloy', qty: 3 }
        ],
        resultText: '陶婶把珍珠对着太阳照了又照，揣进怀里：「下回还有，先给我留着。」'
      },
      decline('陶婶咂咂嘴：「行，你自己戴着好看。」')
    ]
  },
  {
    id: 'cen_pearl',
    npc: 'cen_jie',
    title: '岑姐的收藏',
    text: '「6 颗珍珠，我出一块潮汐芯片和一根钛合金框架。买家是谁，你别打听。」',
    weight: 8,
    onlyWithGoods: true,
    options: [
      {
        id: 'accept',
        label: '交 6 颗珍珠',
        hint: '珍珠×6 → 潮汐芯片×1 + 钛合金×1',
        cost: [{ itemId: 'pearl', qty: 6 }],
        rewardItems: [
          { itemId: 'blueprint_chip', qty: 1 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        resultText: '岑姐一颗颗数过，把珍珠倒进绒布袋：「成色不错，东西归你。」'
      },
      decline('岑姐合上绒布袋：「等你想出手了，我自然会来。」')
    ]
  }
];

export function findNpcEvent(id: string | null | undefined): NpcEventDef | undefined {
  if (!id) return undefined;
  return NPC_EVENTS.find((e) => e.id === id);
}

export interface NpcQuestStepDef {
  id: string;
  title: string;
  /** One-line requirement shown in the quest panel. */
  text: string;
  /** Items handed to the NPC when the step is claimed. */
  cost?: ItemStack[];
  /** Requires a finished building of this kind, optionally at a minimum level. */
  needsBuilding?: { kind: BuildingKind; level?: 1 | 2 | 3 };
  rewardItems?: ItemStack[];
  rewardXp: number;
  resultText: string;
}

export const NPC_QUEST_ORDER: readonly NpcId[] = ['lao_sui', 'tao_shen', 'cen_jie', 'a_wei'];

/**
 * One three-step questline per NPC. Steps are claimed in order through the quest panel
 * (`NPC_ACTION` with `eventId = quest:<npcId>`), so progress survives saves and never expires.
 */
export const NPC_QUESTLINES: Record<NpcId, readonly NpcQuestStepDef[]> = {
  lao_sui: [
    {
      id: 'sui_q1',
      title: '第一网',
      text: '老隋要四条活鱼才肯教你看鱼群。',
      cost: [{ itemId: 'raw_fish', qty: 4 }],
      rewardItems: [{ itemId: 'dried_fish', qty: 4 }],
      rewardXp: 30,
      resultText: '老隋把鱼收进舱，甩给你一串风干鱼柳：「拿去，路上垫垫肚子。」'
    },
    {
      id: 'sui_q2',
      title: '盐从哪来',
      text: '先在甲板上立一座晒盐架，老隋才放心教你晒盐。',
      needsBuilding: { kind: 'salt_rack', level: 1 },
      rewardItems: [{ itemId: 'sea_salt', qty: 6 }],
      rewardXp: 60,
      resultText: '老隋翻了翻盐架上的结晶：「成色不错，这几袋粗盐你拿去用。」'
    },
    {
      id: 'sui_q3',
      title: '腌一舱',
      text: '带上盐和鱼干，老隋给你腌一舱耐放的口粮。',
      cost: [
        { itemId: 'sea_salt', qty: 4 },
        { itemId: 'dried_fish', qty: 4 }
      ],
      rewardItems: [{ itemId: 'sealed_crate', qty: 1 }],
      rewardXp: 120,
      resultText: '老隋封好最后一个箱子：「腌鱼的手艺学会了，这箱子也归你——里头是啥我可没看。」'
    }
  ],
  tao_shen: [
    {
      id: 'tao_q1',
      title: '菜园开张',
      text: '陶婶要先看到你的菜圃，才肯赊给你菜种。',
      needsBuilding: { kind: 'crop_planter', level: 1 },
      rewardItems: [{ itemId: 'seed_pack', qty: 3 }],
      rewardXp: 30,
      resultText: '陶婶捏了捏菜圃的土：「行，够肥。这三包菜种拿去，种坏了别找我。」'
    },
    {
      id: 'tao_q2',
      title: '水货',
      text: '六把海蔬换四袋净水，陶婶的舢板就认这个价。',
      cost: [{ itemId: 'sea_greens', qty: 6 }],
      rewardItems: [{ itemId: 'water_pouch', qty: 4 }],
      rewardXp: 60,
      resultText: '陶婶把水袋塞进你怀里，菜篮子一扣：「合作愉快，下次多带点海蔬。」'
    },
    {
      id: 'tao_q3',
      title: '净水买卖',
      text: '海蔬配海盐，陶婶才肯拿出压箱底的净水滤芯。',
      cost: [
        { itemId: 'sea_greens', qty: 8 },
        { itemId: 'sea_salt', qty: 4 }
      ],
      rewardItems: [{ itemId: 'filter_core', qty: 1 }],
      rewardXp: 120,
      resultText: '陶婶从舱底摸出一根滤芯：「看在你老主顾的份上，便宜你了。」'
    }
  ],
  cen_jie: [
    {
      id: 'cen_q1',
      title: '塑料换铜',
      text: '四捆聚酯瓶换两卷铜芯，岑姐的门路你不用问。',
      cost: [{ itemId: 'polymer_scrap', qty: 4 }],
      rewardItems: [{ itemId: 'copper_coil', qty: 2 }],
      rewardXp: 30,
      resultText: '岑姐吹了声口哨，把铜芯推过来：「下次有塑料尽管找我。」'
    },
    {
      id: 'cen_q2',
      title: '芯片生意',
      text: '六块锈蚀合金，换一张还能用的潮汐芯片。',
      cost: [{ itemId: 'scrap_alloy', qty: 6 }],
      rewardItems: [{ itemId: 'blueprint_chip', qty: 1 }],
      rewardXp: 60,
      resultText: '岑姐把芯片抛给你：「别问我从哪弄来的，问就是捡的。」'
    },
    {
      id: 'cen_q3',
      title: '深渊订单',
      text: '两块钛合构件，换一枚深海反应核——这单你敢接就接。',
      cost: [{ itemId: 'titanium_frame', qty: 2 }],
      rewardItems: [{ itemId: 'abyssal_core', qty: 1 }],
      rewardXp: 150,
      resultText: '岑姐把反应核推到你面前，笑得意味深长：「深海的东西，烫手得很。」'
    }
  ],
  a_wei: [
    {
      id: 'wei_q1',
      title: '蹬起来',
      text: '阿蔚要先看到你的脚踏发电机，才肯把备用铜芯给你。',
      needsBuilding: { kind: 'pedal_generator', level: 1 },
      rewardItems: [{ itemId: 'copper_coil', qty: 3 }],
      rewardXp: 30,
      resultText: '阿蔚拍了拍发电机：「齿轮咬合得不错，这三卷铜芯你拿去接线。」'
    },
    {
      id: 'wei_q2',
      title: '电网改造',
      text: '铜芯加合金，阿蔚帮你把整条电网换成钛合骨架。',
      cost: [
        { itemId: 'copper_coil', qty: 4 },
        { itemId: 'scrap_alloy', qty: 4 }
      ],
      rewardItems: [{ itemId: 'titanium_frame', qty: 2 }],
      rewardXp: 80,
      resultText: '阿蔚拧上最后一颗螺栓：「电网稳了，这两块钛合构件你留着升级炮台。」'
    },
    {
      id: 'wei_q3',
      title: '炮台验收',
      text: '把防御炮台升到 2 级，阿蔚就把压箱底的工业核心送你。',
      needsBuilding: { kind: 'defense_turret', level: 2 },
      rewardItems: [{ itemId: 'industrial_core', qty: 1 }],
      rewardXp: 160,
      resultText: '阿蔚把工业核心抛给你：「炮台验收通过！有这玩意儿，你的船能再快一档。」'
    }
  ]
};
