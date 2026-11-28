/**
 * OPI 维度解读配置 — 参考 OPQ32 体系
 * 每个维度的低分/高分描述来自 OPI Profile Report Template
 */

export interface ProfileDimConfig {
  code: string;
  name: string;
  category: 'TS' | 'FE' | 'RP';
  low_label: string;
  high_label: string;
  low_desc: string;
  high_desc: string;
}

export interface CompetencyDimConfig {
  code: string;
  name: string;
  opi_dims: string[];
  low_desc: string;
  high_desc: string;
}

export interface CompetencyReportConfig {
  name: string;
  description: string;
  dimensions: CompetencyDimConfig[];
}

export interface ReportMappings {
  profile: { dimensions: ProfileDimConfig[] };
  competency_reports: Record<string, CompetencyReportConfig>;
}

export const REPORT_MAPPINGS: ReportMappings = {
  profile: {
    dimensions: [
      { code: 'RP1', name: '影响性', category: 'RP', low_label: '不具说服力', high_label: '有说服力的', low_desc: '不喜欢推销或谈判，很少试图改变他人的看法', high_desc: '喜欢推销，与人谈判时轻松自在，喜欢改变他人的看法' },
      { code: 'RP2', name: '控制性', category: 'RP', low_label: '不喜主导', high_label: '有控制意愿的', low_desc: '喜欢让别人作领导，不喜欢指挥他人，不愿意主导局面', high_desc: '喜欢作领导，喜欢指导他人，主导及控制局面' },
      { code: 'RP3', name: '坦率性', category: 'RP', low_label: '含蓄的', high_label: '直率的', low_desc: '抑制自己不去批评他人，可能不会表达自己的看法', high_desc: '敢于表达个人意见，可以清晰地提出反对意见，勇于批评他人' },
      { code: 'RP4', name: '独立性', category: 'RP', low_label: '从众的', high_label: '想法独立的', low_desc: '接纳大多数人的决定，愿意遵从共识', high_desc: '喜欢按照自己的方式行事，敢于不遵从多数人的决定' },
      { code: 'RP5', name: '外向性', category: 'RP', low_label: '内向的', high_label: '外向的', low_desc: '在群体中较沉默寡言，不喜欢成为别人注目的焦点', high_desc: '活跃于群体中，健谈，喜欢受人注目' },
      { code: 'RP6', name: '合群性', category: 'RP', low_label: '独立的', high_label: '合群的', low_desc: '享受独处，重视个人独处的时间，很少需要他人的陪伴', high_desc: '喜欢与人为伴，享受团队工作，没有同伴时或会感到寂寞' },
      { code: 'RP7', name: '自信性', category: 'RP', low_label: '害羞的', high_label: '社交自信的', low_desc: '在较不正式的社交场合中感觉比较自在，与人初次见面会感到局促不安', high_desc: '与人初次见面时感到轻松自在，正式社交场合中泰然处之' },
      { code: 'RP8', name: '谦虚性', category: 'RP', low_label: '爱表现的', high_label: '谦虚的', low_desc: '使别人知道自己的优点与成就，谈论个人的成功', high_desc: '不喜欢谈论自己的成就，绝口不提个人的成功' },
      { code: 'RP9', name: '民主性', category: 'RP', low_label: '独断的', high_label: '民主的', low_desc: '决策时无意咨询他人，比较喜欢独自做决定', high_desc: '作决策前广泛地咨询并让别人参与，较少可能独自作决定' },
      { code: 'RP10', name: '关怀性', category: 'RP', low_label: '冷漠的', high_label: '关怀的', low_desc: '选择性地关心及同情他人，不关心别人的私人问题', high_desc: '体贴及同情他人，热心帮助并支持别人解决困难' },
      { code: 'TS1', name: '逻辑性', category: 'TS', low_label: '直觉的', high_label: '数据推理的', low_desc: '与处理事实或数据相比，更喜欢分析意见或感觉', high_desc: '喜爱分析统计性的资讯，根据事实及数据作决策' },
      { code: 'TS2', name: '批判性', category: 'TS', low_label: '接受的', high_label: '批判性分析的', low_desc: '不会专注于潜在的限制，不喜欢批判性地分析资料', high_desc: '批判性地评估资料，寻找潜在的限制，专注于找出错处' },
      { code: 'TS3', name: '分析性', category: 'TS', low_label: '不喜分析的', high_label: '分析的', low_desc: '不会深究别人行为的动机，不喜欢分析他人', high_desc: '尝试了解别人的行为及动机，喜欢分析他人' },
      { code: 'TS4', name: '传统性', category: 'TS', low_label: '创新的', high_label: '传统的', low_desc: '喜欢工作方法有变化，较喜欢新的方式', high_desc: '喜欢固有的方法，喜欢以比较传统的方式去做事' },
      { code: 'TS5', name: '抽象性', category: 'TS', low_label: '务实的', high_label: '抽象的', low_desc: '较喜欢处理实用性问题，不喜欢处理抽象的概念', high_desc: '对理论有兴趣，喜欢讨论抽象的概念' },
      { code: 'TS6', name: '创新性', category: 'TS', low_label: '改良的', high_label: '创新的', low_desc: '喜欢在现有想法上发挥，而非产生新的想法', high_desc: '产生新的想法，乐于有新的创意，设想具原创性的解决方案' },
      { code: 'TS7', name: '追求多样性', category: 'TS', low_label: '规律的', high_label: '追求变化的', low_desc: '喜爱规律，不介意刻板重复性的工作', high_desc: '寻求多变，尝试新事物，对刻板重复的工作感到沉闷' },
      { code: 'TS8', name: '适应性', category: 'TS', low_label: '一致的', high_label: '能适应的', low_desc: '在各种情境下行为一致，不会因不同人而改变行为', high_desc: '喜欢改变行为去适应各种情境，对不同的人采用不同的方式' },
      { code: 'TS9', name: '前瞻性', category: 'TS', low_label: '短期的', high_label: '战略性思考的', low_desc: '较着重眼前而非长远的问题，较少采取战略性的观点', high_desc: '以长远的看法，设定未来的目标，更有可能采取战略性的观点' },
      { code: 'TS10', name: '细节敏感', category: 'TS', low_label: '粗略的', high_label: '对细节敏感的', low_desc: '不容易非常关注细节，做事较没有系统与条理性', high_desc: '注重细节，喜欢有条不紊，有系统及有条理地工作' },
      { code: 'TS11', name: '责任性', category: 'TS', low_label: '弹性的', high_label: '认真负责的', low_desc: '认为工作完成限期是有弹性的，能够接受工作滞后的情况', high_desc: '专注于如期完成工作，坚持直到工作完成' },
      { code: 'TS12', name: '遵从性', category: 'TS', low_label: '自由的', high_label: '遵从规则的', low_desc: '不受规则与程序的约束，准备打破成规', high_desc: '遵从规则，喜欢有清晰的指引，不喜欢打破成规' },
      { code: 'FE1', name: '轻松性', category: 'FE', low_label: '紧张的', high_label: '轻松的', low_desc: '容易感到紧张，难以放松', high_desc: '容易放松，很少感到压力，通常较为平静与无忧' },
      { code: 'FE2', name: '忧虑性', category: 'FE', low_label: '平静的', high_label: '忧虑的', low_desc: '在重要场合来临前感到平静，较少受到重大事件影响', high_desc: '在重要场合来临前感到紧张，担心事情会出错' },
      { code: 'FE3', name: '坚韧性', category: 'FE', low_label: '敏感的', high_label: '意志坚强的', low_desc: '敏感，容易因别人的批评而受伤', high_desc: '不会轻易被伤害，能不理会别人的侮辱' },
      { code: 'FE4', name: '乐观性', category: 'FE', low_label: '悲观的', high_label: '乐观的', low_desc: '担心未来，认为事情会向坏的方向发展', high_desc: '认为事情会往好的方向发展，对未来抱有乐观态度' },
      { code: 'FE5', name: '信任性', category: 'FE', low_label: '怀疑的', high_label: '信赖的', low_desc: '对别人的意图有所警戒，较难信任别人', high_desc: '信赖他人，认为他人是诚实可靠的' },
      { code: 'FE6', name: '自控性', category: 'FE', low_label: '外露的', high_label: '情绪控制的', low_desc: '公开于表达情感，很难隐藏感受', high_desc: '很少表露情绪情感，喜怒不形于色' },
      { code: 'FE7', name: '精力性', category: 'FE', low_label: '从容的', high_label: '精力充沛的', low_desc: '喜欢以平稳的步调处事，不喜欢过重的工作负担', high_desc: '精力旺盛，喜欢保持忙碌，喜欢充实的工作' },
      { code: 'FE8', name: '竞争性', category: 'FE', low_label: '合作的', high_label: '竞争的', low_desc: '不喜欢与人竞争，认为参与比胜利更为重要', high_desc: '喜爱与人竞争，重视胜利，不喜欢失败' },
      { code: 'FE9', name: '成就性', category: 'FE', low_label: '满足的', high_label: '追求成就的', low_desc: '不太看重事业的发展，着眼于可达成的目标', high_desc: '事业心重且具有野心，乐于达成艰巨的目标' },
      { code: 'FE10', name: '果断性', category: 'FE', low_label: '谨慎的', high_label: '果断的', low_desc: '作决策时倾向非常谨慎，需要较长时间来作出决定', high_desc: '迅速做出决策，很快可以得到结论，较不谨慎' },
    ],
  },
  competency_reports: {
    universal: {
      name: '通用能力报告',
      description: '基于OPI 32维度，映射为10项通用职场核心能力',
      dimensions: [
        { code: 'teamwork', name: '团队合作', opi_dims: ['RP6', 'RP9', 'RP10'], low_desc: '倾向于独立工作，较少主动寻求他人协作，在团队中可能处于旁观者角色', high_desc: '善于与他人协作，重视团队意见，乐于支持和帮助同事，在团队中发挥积极作用' },
        { code: 'communication', name: '沟通影响', opi_dims: ['RP1', 'RP3', 'RP5'], low_desc: '在沟通中较为被动含蓄，不太善于说服他人或公开表达自己的观点', high_desc: '善于说服和影响他人，能够清晰地表达观点，在社交场合活跃且自信' },
        { code: 'analytical', name: '分析思维', opi_dims: ['TS1', 'TS2', 'TS3'], low_desc: '更依赖直觉和经验做判断，较少深入分析数据和逻辑关系', high_desc: '善于逻辑推理和数据分析，能够批判性地评估信息，深入洞察问题的本质' },
        { code: 'innovation', name: '创新变革', opi_dims: ['TS6', 'TS7', 'TS8'], low_desc: '偏好稳定和常规，较少主动寻求变革，适应变化可能需要较长时间', high_desc: '富有创造力和创新精神，善于灵活应变，积极推动变革和尝试新方法' },
        { code: 'execution', name: '执行落地', opi_dims: ['TS11', 'TS10', 'FE9'], low_desc: '在执行过程中可能缺乏条理性和坚持度，对细节关注不够', high_desc: '注重细节和条理，能够坚持完成工作，具有强烈的成就驱动力' },
        { code: 'emotional_mgmt', name: '情绪管理', opi_dims: ['FE1', 'FE3', 'FE6'], low_desc: '情绪波动较大，容易受外界影响，在压力下可能表现不稳定', high_desc: '情绪稳定，能够有效控制情绪表达，在压力下保持冷静和韧性' },
        { code: 'interpersonal', name: '人际敏锐', opi_dims: ['RP7', 'FE5', 'TS3'], low_desc: '对他人行为和动机的洞察力有限，在人际交往中可能不够敏感', high_desc: '善于察言观色，对他人的行为动机有深刻洞察，在人际互动中游刃有余' },
        { code: 'strategic', name: '战略视野', opi_dims: ['TS9', 'TS5', 'FE4'], low_desc: '倾向于关注眼前事务，较少从战略高度思考问题', high_desc: '具有长远眼光和战略思维，善于理论推演和抽象思考，对未来持乐观态度' },
        { code: 'self_drive', name: '自我驱动', opi_dims: ['FE9', 'FE8', 'FE7'], low_desc: '工作节奏较为平稳，不太追求竞争和高强度，满足于现状', high_desc: '充满活力和竞争意识，事业心强，乐于接受挑战并追求卓越' },
        { code: 'responsibility', name: '责任担当', opi_dims: ['TS11', 'TS12', 'FE3'], low_desc: '在规则遵守和责任承担方面可能不够严格，面对压力容易退缩', high_desc: '严格遵守规则和承诺，具有高度的责任感和坚韧性，能够承受压力' },
      ],
    },
    sales: {
      name: '销售及销售管理能力报告',
      description: '基于OPI 32维度，映射为8项销售及销售管理核心能力',
      dimensions: [
        { code: 'customer_influence', name: '客户影响', opi_dims: ['RP1', 'RP5', 'RP3'], low_desc: '在与客户沟通时较为被动和含蓄，不太善于主动推销或影响客户决策', high_desc: '善于与客户建立联系并施加影响，能够自信地表达观点并说服客户' },
        { code: 'achievement_drive', name: '成就驱动', opi_dims: ['FE9', 'FE8', 'FE10'], low_desc: '对销售目标的追求不够强烈，缺乏竞争意识和决断力', high_desc: '具有强烈的目标感和竞争意识，能够快速做出决策并全力以赴达成销售目标' },
        { code: 'resilience', name: '抗压韧性', opi_dims: ['FE3', 'FE1', 'FE2'], low_desc: '在销售挫折面前容易产生情绪波动，面对客户拒绝可能难以恢复', high_desc: '面对销售压力和客户拒绝能够保持冷静和坚韧，快速调整状态继续前进' },
        { code: 'relationship', name: '关系经营', opi_dims: ['RP6', 'RP10', 'FE5'], low_desc: '在客户关系维护方面投入不足，对他人的信任度较低', high_desc: '善于建立和维护客户关系，真诚关心客户需求，赢得客户的信任和好感' },
        { code: 'adaptability', name: '灵活应变', opi_dims: ['TS8', 'TS7', 'FE4'], low_desc: '销售方式较为固定，面对不同客户采用类似方法', high_desc: '能够根据不同客户和情境灵活调整销售策略，善于尝试新方法，保持乐观积极' },
        { code: 'negotiation', name: '谈判能力', opi_dims: ['RP1', 'RP2', 'FE10'], low_desc: '在谈判中倾向于退让，不善于主导局面或快速做出让步决策', high_desc: '善于在谈判中掌控局面，能够自信地引导谈判方向并快速做出判断' },
        { code: 'team_leadership', name: '团队领导', opi_dims: ['RP2', 'RP9', 'FE7'], low_desc: '在销售团队管理中可能缺乏主见和活力，较少主动承担领导责任', high_desc: '善于带领销售团队，注重团队参与和协作，精力充沛地推动团队业绩' },
        { code: 'market_insight', name: '市场洞察', opi_dims: ['TS3', 'TS9', 'TS2'], low_desc: '对市场趋势和竞争态势的敏感度不足，缺乏批判性分析能力', high_desc: '善于分析市场动态和竞争格局，能够前瞻性地识别商机并发现关键问题' },
      ],
    },
    leadership: {
      name: '领导力报告',
      description: '基于OPI 32维度，映射为8项领导力核心维度',
      dimensions: [
        { code: 'strategic_leadership', name: '战略领导', opi_dims: ['TS9', 'TS5', 'RP2'], low_desc: '缺乏长远战略眼光，较少从全局角度思考问题', high_desc: '具有卓越的战略思维和全局视野，善于理论升华并以身作则带领团队前进' },
        { code: 'change_driving', name: '变革推动', opi_dims: ['TS6', 'TS7', 'TS8'], low_desc: '对组织变革持保守态度，偏好维持现状，面对变化时反应较慢', high_desc: '富有创新精神和变革意识，善于灵活应对变化，积极推动组织转型和创新发展' },
        { code: 'decision_making', name: '决策力', opi_dims: ['FE10', 'TS1', 'TS2'], low_desc: '决策过程犹豫不决，缺乏数据支撑和批判性思维', high_desc: '决策果断高效，善于基于数据和逻辑进行批判性分析，快速做出正确判断' },
        { code: 'vision_comm', name: '愿景沟通', opi_dims: ['RP1', 'RP3', 'FE4'], low_desc: '在传达组织愿景时缺乏感染力，较少公开表达对未来的乐观态度', high_desc: '善于描绘愿景并感染他人，能够坦诚地沟通战略方向，对未来充满信心' },
        { code: 'team_empowerment', name: '团队赋能', opi_dims: ['RP9', 'RP10', 'FE5'], low_desc: '倾向于独自决策，对团队成员的关心和信任不足', high_desc: '善于倾听和咨询团队意见，真诚关心下属发展，营造信任和协作的氛围' },
        { code: 'emotional_intel', name: '情绪智能', opi_dims: ['FE6', 'FE1', 'FE3'], low_desc: '情绪控制能力有待提升，在压力情境下可能表现不够稳定', high_desc: '具有出色的情绪管理能力，在高压环境下保持冷静从容，展现出强大的心理韧性' },
        { code: 'achievement', name: '成就驱动', opi_dims: ['FE9', 'FE8', 'FE7'], low_desc: '对个人和组织成就的追求不够强烈，工作节奏较为平稳', high_desc: '具有强烈的成就动机和竞争意识，精力充沛地推动组织目标达成' },
        { code: 'responsibility', name: '责任担当', opi_dims: ['TS11', 'TS12', 'FE3'], low_desc: '在责任承担和规则遵守方面可能有所松懈，面对压力时不够坚定', high_desc: '具有高度的责任感和规则意识，面对困难时能够坚守岗位、勇担重任' },
      ],
    },
  },
};

export type ReportType = 'profile' | 'universal' | 'sales' | 'leadership';

export const REPORT_TYPE_OPTIONS: { id: ReportType; name: string; required?: boolean }[] = [
  { id: 'profile', name: 'Profile 职业个性简介', required: true },
  { id: 'universal', name: '通用能力报告' },
  { id: 'sales', name: '销售及销售管理能力报告' },
  { id: 'leadership', name: '领导力报告' },
];

export function mapDimsToCompetencies(
  convertedScores: Record<string, number>,
  dims: CompetencyDimConfig[],
) {
  return dims.map(dim => {
    const vals = dim.opi_dims.map(d => convertedScores[d] ?? 4.5);
    const avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
    const level: string = avg >= 6.5 ? '高' : avg >= 3.5 ? '中' : '低';
    return { ...dim, score: avg, level };
  });
}
