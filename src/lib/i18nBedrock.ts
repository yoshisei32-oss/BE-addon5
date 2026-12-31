import { ABILITIES } from '../data/abilities';
import type { AbilityParamsMap, ElementId } from '../types/addon';

export type SupportedLang = 'ja' | 'en' | 'zh' | 'ko' | 'es';

export const SUPPORTED_LANGS: SupportedLang[] = ['ja', 'en', 'zh', 'ko', 'es'];

export const BEDROCK_LANG_CODES: Record<SupportedLang, string> = {
  ja: 'ja_JP',
  en: 'en_US',
  zh: 'zh_CN',
  ko: 'ko_KR',
  es: 'es_ES',
};

interface ElementTextEntry {
  style: string;
  weapon: string;
  skill: string;
  skillLabel: string;
  ult: string;
  ultLabel: string;
}

const ELEMENT_TEXT_I18N: Record<Exclude<SupportedLang, 'ja'>, Record<ElementId, ElementTextEntry>> = {
  en: {
    fire: {
      style: 'Fire',
      weapon: 'Blazing Nunchaku',
      skill: 'Spiral Flame Whips',
      skillLabel: 'Dash + Double X-Slash & Burn',
      ult: 'Twin Fire Dragon Roar',
      ultLabel: 'Multi-hit Spiral Burn + End Blast',
    },
    water: {
      style: 'Water',
      weapon: 'Frost Naginata',
      skill: 'Azure Vortex Prison',
      skillLabel: 'Vortex Pull + Frost Root',
      ult: 'Glacial Tsunami',
      ultLabel: 'Pushback Waves + Self Speed',
    },
    earth: {
      style: 'Earth',
      weapon: 'Ironstone Warhammer',
      skill: 'Stone Shield Bash',
      skillLabel: 'Guard & Absorb + Heavy Push',
      ult: 'Titan Crush Fist',
      ultLabel: 'High Launch + 360° Shockwave',
    },
    air: {
      style: 'Air',
      weapon: 'Cyclone Feather Staff',
      skill: 'Twin Gale Fans',
      skillLabel: 'Boomerang Slash + Leap Buff',
      ult: 'Tempest Tornado',
      ultLabel: 'Continuous Pull + Aerial Juggle',
    },
    lightning: {
      style: 'Lightning',
      weapon: 'Violet Short Halberd',
      skill: 'Lightning Triangle',
      skillLabel: 'Chain Lightning + Brief Stun',
      ult: 'Thunder Emperor Lance',
      ultLabel: 'Long-range Piercing Railgun',
    },
    magma: {
      style: 'Magma',
      weapon: 'Magma Greataxe',
      skill: 'Eruption Fissure',
      skillLabel: '4-Stage Chain Eruption + Burn',
      ult: 'Volcanic Ring Ruin',
      ultLabel: 'Eruption Zone + Final Blast',
    },
    metal: {
      style: 'Metal',
      weapon: 'Steel Twin Sickles',
      skill: 'Steel Cross Bind',
      skillLabel: 'Wire Pull Hook',
      ult: 'Iron Wall Crush',
      ultLabel: 'Twin Wall Crush + Iron Armor',
    },
    blood: {
      style: 'Blood',
      weapon: 'Crimson Curved Blade',
      skill: 'Crimson Thorn Bind',
      skillLabel: 'HP Drain + Bleed Wither',
      ult: 'Full Moon Blood Bind',
      ultLabel: 'Puppet Lift + Heavy Life Drain',
    },
    sand: {
      style: 'Sand',
      weapon: 'Sandstorm Chakram',
      skill: 'Yellow Sand Ring',
      skillLabel: 'Backstep + Blind Smoke',
      ult: 'Sand Prison Cyclone',
      ultLabel: 'Orbiting Sandstorm + Blindness',
    },
    plant: {
      style: 'Plant',
      weapon: 'Verdant Vine Spear',
      skill: 'Twin Briar Vines',
      skillLabel: 'Root Snare + Self Regen',
      ult: 'Ancient Forest Cage',
      ultLabel: 'Escape-Proof Cage + Sanctuary',
    },
    mist: {
      style: 'Mist',
      weapon: 'Mist Fan Blade',
      skill: 'Phantom Mist Blink',
      skillLabel: 'Rewind HP, Pos & View (3s)',
      ult: 'Veil of Thick Fog',
      ultLabel: 'Stealth Zone + Confusing Fog',
    },
    mirror: {
      style: 'Mirror',
      weapon: 'Mirror Guard Ring',
      skill: 'Gale Parry',
      skillLabel: '2.2x Counter Parry + Heal',
      ult: 'Thunder Reversal Rite',
      ultLabel: 'Debuff Transfer + Low-HP Beam',
    },
    sonic: {
      style: 'Sonic',
      weapon: 'Echo Flute Halberd',
      skill: 'Resonance Shatter',
      skillLabel: 'CD Extend + Cast Interrupt',
      ult: 'Sky Bison Roar',
      ultLabel: 'Arrow Clear + 3-Beat Sonic Combo',
    },
    comet: {
      style: 'Comet',
      weapon: 'Comet Star Staff',
      skill: 'Meteor Swap',
      skillLabel: 'Position Swap (No Return)',
      ult: 'Eclipse Stasis',
      ultLabel: 'Timed Freeze + Collapse Blast',
    },
    smoke: {
      style: 'Sun',
      weapon: 'Sunfire Twin Rings',
      skill: 'Ember Mines',
      skillLabel: 'Warning Ring + 3 Chain Mines',
      ult: 'Twin Dragon Sky Dance',
      ultLabel: 'Levitation + Dive Bomb Blast',
    },
    combustion: {
      style: 'Combustion',
      weapon: 'Blast Seal Gauntlet',
      skill: 'Scorching Pulse',
      skillLabel: 'Ranged Blast Orb (13.5m)',
      ult: 'Third Eye Ruin Beam',
      ultLabel: 'Long-Range Third Eye Blast (24m)',
    },
    avatar: {
      style: 'Avatar',
      weapon: 'Four-Element Staff',
      skill: 'Elemental Volley',
      skillLabel: 'Ranged 3-Element Shots (16m)',
      ult: 'Avatar Convergence',
      ultLabel: 'Hover + 28m Piercing Beam',
    },
    spirit: {
      style: 'Spirit',
      weapon: 'Twin Spirit Fans',
      skill: 'Spirit Purification',
      skillLabel: 'Wave Pulse + Slow & Heal (17m)',
      ult: 'Harmonic Convergence',
      ultLabel: 'Twin Rings + 30m Spirit Beam',
    },
    cosmic: {
      style: 'Cosmic',
      weapon: 'Star-Ring Staff',
      skill: 'Seven-Chakra Flash',
      skillLabel: 'Piercing 7-Ring Laser (20m)',
      ult: 'Cosmic Awakening',
      ultLabel: 'Star Crown + 34m Nova Pillar',
    },
    ice: {
      style: 'Ice',
      weapon: 'Frost Crystal Greatsword',
      skill: 'Ice Lance Barrage',
      skillLabel: 'Ice Slide Dash + Piercing Lance',
      ult: 'Absolute Zero Prison',
      ultLabel: 'Freeze Cage + Burst Shatter',
    },
    gravity: {
      style: 'Gravity',
      weapon: 'Starfall Warhammer',
      skill: 'Gravity Slam',
      skillLabel: 'Low-G Leap + Pull Slam',
      ult: 'Black Star Singularity',
      ultLabel: 'Vortex Pull + Implosion',
    },
    void: {
      style: 'Void',
      weapon: 'Void Rift Blade',
      skill: 'Void Rift Dash',
      skillLabel: 'Instant Blink (8.5m) + Slash',
      ult: 'Event Horizon',
      ultLabel: 'Dimensional Rupture + Burst',
    },
    poison: {
      style: 'Poison',
      weapon: 'Venom Serpent Sickle',
      skill: 'Venom Mist',
      skillLabel: 'Backstep Leap + Stealth & Poison',
      ult: 'Plague Garden',
      ultLabel: 'Expanding Venom Field',
    },
    crystal: {
      style: 'Crystal',
      weapon: 'Crimson Prism Spear',
      skill: 'Crystal Spike Rush',
      skillLabel: 'Jet Dash + Spike Knockback',
      ult: 'Prism Sanctuary',
      ultLabel: 'Crystal Ring + Heal & Blast',
    },
  },
  zh: {
    fire: {
      style: '火之型',
      weapon: '烈火双节棍',
      skill: '炎螺旋双鞭',
      skillLabel: '突进＋2连X斩・灼烧',
      ult: '双炎龙咆哮',
      ultLabel: '多段螺旋灼烧＋终点爆炸',
    },
    water: {
      style: '水之型',
      weapon: '苍冰长薙刀',
      skill: '苍龙涡牢',
      skillLabel: '漩涡牵引＋冰结定身',
      ult: '冰华海啸',
      ultLabel: '连续击退波＋自身加速',
    },
    earth: {
      style: '土之型',
      weapon: '岩钢大战锤',
      skill: '岩盾冲壁',
      skillLabel: '铁壁格挡吸收＋重推',
      ult: '巨神碎拳',
      ultLabel: '高空击飞＋全方位冲击波',
    },
    air: {
      style: '风之型',
      weapon: '旋风羽棍',
      skill: '风双扇刈舞',
      skillLabel: '往返回旋＋跳跃加速',
      ult: '岚帝龙卷',
      ultLabel: '持续牵引＋空中浮空连击',
    },
    lightning: {
      style: '雷之型',
      weapon: '紫电短戟',
      skill: '雷锁三角阵',
      skillLabel: '连锁闪电＋短暂眩晕',
      ult: '雷帝之戟',
      ultLabel: '超高速长距离贯穿雷枪',
    },
    magma: {
      style: '熔岩之型',
      weapon: '熔岩巨斧',
      skill: '喷火裂地波',
      skillLabel: '4段连锁喷发＋灼烧',
      ult: '火山圆环之灭',
      ultLabel: '持续喷发领域＋终极爆炸',
    },
    metal: {
      style: '钢铁之型',
      weapon: '钢铁双镰刃',
      skill: '钢线十字缚',
      skillLabel: '钢丝拉回钩爪',
      ult: '钢铁障壁压杀',
      ultLabel: '左右夹击＋铁壁护甲',
    },
    blood: {
      style: '血潮之型',
      weapon: '绯月曲刀',
      skill: '绯棘束缚',
      skillLabel: '吸血＋出血凋零',
      ult: '满月血阵之缚',
      ultLabel: '傀儡吊起＋大量吸血',
    },
    sand: {
      style: '砂尘之型',
      weapon: '砂风圆月刃',
      skill: '黄砂旋轮',
      skillLabel: '后撤步＋致盲烟幕',
      ult: '砂牢巨旋风',
      ultLabel: '环绕沙暴＋短暂致盲',
    },
    plant: {
      style: '翠藤之型',
      weapon: '翠蔓护杖枪',
      skill: '荆棘双蔓',
      skillLabel: '定身束缚＋自身再生',
      ult: '巨木森罗槛',
      ultLabel: '防逃囚笼＋圣域再生',
    },
    mist: {
      style: '雾影之型',
      weapon: '雾隐扇刃',
      skill: '幻雾转移',
      skillLabel: '回溯3秒前的HP・位置・视角',
      ult: '迷魂浓雾',
      ultLabel: '隐身领域＋干扰浓雾',
    },
    mirror: {
      style: '镜反之型',
      weapon: '圆镜护轮',
      skill: '气流招架',
      skillLabel: '2.2倍反击＋回血',
      ult: '雷光反转之仪',
      ultLabel: '异常转移＋低血逆转炮',
    },
    sonic: {
      style: '音响之型',
      weapon: '鸣弦笛戟',
      skill: '反响破音',
      skillLabel: '延长CD＋打断吟唱',
      ult: '飞牛轰咆',
      ultLabel: '清除箭矢＋3拍音波连击',
    },
    comet: {
      style: '星霜之型',
      weapon: '彗星星杖',
      skill: '流星换位',
      skillLabel: '位置互换（不返回）',
      ult: '日食时停',
      ultLabel: '倒计时时停＋崩坏爆炸',
    },
    smoke: {
      style: '阳炎之型',
      weapon: '焰舞双环',
      skill: '阳炎地雷',
      skillLabel: '警戒环＋3连诱爆地雷',
      ult: '双龙空中舞',
      ultLabel: '持续浮空＋俯冲爆轰',
    },
    combustion: {
      style: '爆炎之型',
      weapon: '爆印铁甲',
      skill: '焦热脉动',
      skillLabel: '远程爆散光球(13.5m)',
      ult: '第三只眼破灭光',
      ultLabel: '超远程第三只眼爆闪(24m)',
    },
    avatar: {
      style: '轮回之型',
      weapon: '四元大杖',
      skill: '四元连弹',
      skillLabel: '远程3连元素弹(16m)',
      ult: '神域・四元素破',
      ultLabel: '浮空＋28m贯穿神光炮',
    },
    spirit: {
      style: '灵界之型',
      weapon: '灵界双灯扇',
      skill: '灵波净化',
      skillLabel: '远程灵波＋减速与自愈(17m)',
      ult: '和谐汇聚',
      ultLabel: '双灵环浮空＋30m贯穿灵炮',
    },
    cosmic: {
      style: '宇宙之型',
      weapon: '星环圣杖',
      skill: '七轮闪光',
      skillLabel: '贯穿七轮激光(20m)＋加速',
      ult: '星神觉醒',
      ultLabel: '星冠浮空＋34m新星光柱',
    },
    ice: {
      style: '冰结之型',
      weapon: '冰晶大剑',
      skill: '冰枪连突',
      skillLabel: '滑冰突进＋贯通冰枪',
      ult: '绝对零度冰牢',
      ultLabel: '冻结囚笼＋碎冰爆发',
    },
    gravity: {
      style: '重力之型',
      weapon: '星引战锤',
      skill: '重力坠击',
      skillLabel: '低重力跳跃＋俯冲压制',
      ult: '黑星引力漩涡',
      ultLabel: '黑洞吸引＋重力塌缩',
    },
    void: {
      style: '虚空之型',
      weapon: '虚空裂刃',
      skill: '虚空裂隙突进',
      skillLabel: '瞬间闪现(8.5m)＋裂空斩',
      ult: '虚无视界',
      ultLabel: '次元崩裂＋终焉爆发',
    },
    poison: {
      style: '瘴气之型',
      weapon: '毒蛇曲镰',
      skill: '剧毒迷雾',
      skillLabel: '后跳回避・隐身＋毒雾',
      ult: '蛊毒雾园',
      ultLabel: '大范围剧毒领域',
    },
    crystal: {
      style: '晶辉之型',
      weapon: '红晶刺枪',
      skill: '晶刺突袭',
      skillLabel: '晶辉二段突进＋击飞',
      ult: '万华晶圣域',
      ultLabel: '晶环结界＋回血＆破灭',
    },
  },
  ko: {
    fire: {
      style: '화의 형',
      weapon: '열화의 쌍절곤',
      skill: '염나선 쌍채찍',
      skillLabel: '돌진＋2연 X베기・화상',
      ult: '쌍염룡의 포효',
      ultLabel: '다단 나선 화상＋종점 폭발',
    },
    water: {
      style: '수의 형',
      weapon: '창빙의 장나기나타',
      skill: '창룡의 소용돌이 감옥',
      skillLabel: '끌어당김＋빙결 속박',
      ult: '빙화의 해일',
      ultLabel: '연속 밀쳐내기＋자신 가속',
    },
    earth: {
      style: '토의 형',
      weapon: '암강의 대전퇴',
      skill: '암순의 충벽',
      skillLabel: '철벽 가드・흡수＋강력 밀침',
      ult: '거신의 쇄권',
      ultLabel: '고고도 띄우기＋전방위 충격파',
    },
    air: {
      style: '풍의 형',
      weapon: '선풍의 깃봉',
      skill: '풍쌍선의 베기춤',
      skillLabel: '왕복 부메랑＋도약 가속',
      ult: '람제의 토네이도',
      ultLabel: '지속 흡인＋공중 부유 연격',
    },
    lightning: {
      style: '뇌의 형',
      weapon: '자전의 단극',
      skill: '뇌쇄의 삼각진',
      skillLabel: '연쇄 번개＋순간 기절',
      ult: '뇌제의 극',
      ultLabel: '초고속 장거리 관통 레일건',
    },
    magma: {
      style: '용암의 형',
      weapon: '용암의 거도끼',
      skill: '분화 열지파',
      skillLabel: '4단계 연쇄 분화＋화상',
      ult: '화산 원환의 멸망',
      ultLabel: '지속 분화 구역＋최종 대폭발',
    },
    metal: {
      style: '강철의 형',
      weapon: '강철 쌍낫날',
      skill: '강선의 십자박',
      skillLabel: '와이어 끌어당김 훅',
      ult: '강철 장벽 압살',
      ultLabel: '좌우 압착＋철벽 아머',
    },
    blood: {
      style: '혈조의 형',
      weapon: '비월의 곡도',
      skill: '비극의 속박',
      skillLabel: '흡혈＋출혈 위더',
      ult: '만월 혈진의 속박',
      ultLabel: '인형 들어올리기＋대량 흡혈',
    },
    sand: {
      style: '모래의 형',
      weapon: '사풍의 원월인',
      skill: '황사의 선륜',
      skillLabel: '백스텝＋실명 연막',
      ult: '사뢰의 거선풍',
      ultLabel: '회전 모래폭풍＋실명',
    },
    plant: {
      style: '초목의 형',
      weapon: '취만의 호장창',
      skill: '가시 쌍덩굴',
      skillLabel: '발 묶기＋자신 재생',
      ult: '거목의 삼라 우리',
      ultLabel: '도주 방지 우리＋성역 재생',
    },
    mist: {
      style: '무영의 형',
      weapon: '무은의 부채날',
      skill: '환무의 전이',
      skillLabel: '3초 전 HP・위치・시점 복귀',
      ult: '미혼의 짙은 안개',
      ultLabel: '은신 구역＋교란 안개',
    },
    mirror: {
      style: '경반의 형',
      weapon: '원경의 호륜',
      skill: '기류 받아넘기기',
      skillLabel: '2.2배 패링 반격＋회복',
      ult: '뇌광 반전의 의식',
      ultLabel: '상태이상 전이＋저체력 역전포',
    },
    sonic: {
      style: '음향의 형',
      weapon: '명현의 피리극',
      skill: '반향의 파음',
      skillLabel: '쿨타임 연장＋시전 방해',
      ult: '비우의 굉포',
      ultLabel: '화살 제거＋3박자 음파 연격',
    },
    comet: {
      style: '성상의 형',
      weapon: '혜성의 별지팡이',
      skill: '유성의 위치교환',
      skillLabel: '위치 교환 스왑 (복귀 없음)',
      ult: '일식의 시간정지',
      ultLabel: '카운트 시간정지＋붕괴 폭발',
    },
    smoke: {
      style: '양염의 형',
      weapon: '염무의 쌍환',
      skill: '양염의 기뢰',
      skillLabel: '경고 링＋유폭 기뢰×3',
      ult: '쌍룡의 공중무',
      ultLabel: '상시 부유＋급강하 폭격',
    },
    combustion: {
      style: '폭염의 형',
      weapon: '폭인의 철갑',
      skill: '초열의 맥동',
      skillLabel: '원거리 폭발 광구(13.5m)',
      ult: '제3의 눈・파멸광',
      ultLabel: '초원거리 제3의 눈 폭섬(24m)',
    },
    avatar: {
      style: '윤회의 형',
      weapon: '사원의 대지팡이',
      skill: '사원의 연탄',
      skillLabel: '원거리 3연 원소탄(16m)',
      ult: '신역・사원소파',
      ultLabel: '공중 부유＋28m 관통 신광포',
    },
    spirit: {
      style: '영계의 형',
      weapon: '영계의 쌍등선',
      skill: '영파의 정화',
      skillLabel: '원거리 영파＋둔화＆자가회복(17m)',
      ult: '조화의 수렴',
      ultLabel: '쌍영환 부유＋30m 관통 영광포',
    },
    cosmic: {
      style: '우주의 형',
      weapon: '성환의 성지팡이',
      skill: '칠륜의 섬광',
      skillLabel: '관통 7륜 레이저(20m)＋가속',
      ult: '성신의 각성',
      ultLabel: '성관 부유＋34m 초신성 광기둥',
    },
    ice: {
      style: '빙결의 형',
      weapon: '빙정 대검',
      skill: '얼음 창 연타',
      skillLabel: '빙상 대시＋빙창 관통',
      ult: '절대영도 빙옥',
      ultLabel: '동결 감옥＋파쇄 폭발',
    },
    gravity: {
      style: '중력의 형',
      weapon: '성인의 전투망치',
      skill: '중력 강타',
      skillLabel: '저중력 도약＋급강하 강타',
      ult: '흑성 인력 와류',
      ultLabel: '블랙홀 흡인＋붕괴 폭발',
    },
    void: {
      style: '공허의 형',
      weapon: '공허의 열도',
      skill: '공허 균열 돌진',
      skillLabel: '순간 점멸(8.5m)＋공간 베기',
      ult: '사건의 지평선',
      ultLabel: '차원 붕괴＋종말 폭발',
    },
    poison: {
      style: '장기의 형',
      weapon: '독사 곡낫',
      skill: '맹독 안개',
      skillLabel: '백스텝 은신＋독안개',
      ult: '고독의 안개 정원',
      ultLabel: '광역 맹독 영역',
    },
    crystal: {
      style: '정휘의 형',
      weapon: '홍정 찌르기창',
      skill: '수정 가시 돌격',
      skillLabel: '수정 2단 돌진＋밀치기',
      ult: '만화정 성역',
      ultLabel: '수정 결계＋회복＆폭발',
    },
  },
  es: {
    fire: {
      style: 'Fuego',
      weapon: 'Nunchakus Ígneos',
      skill: 'Látigos de Espiral Ígnea',
      skillLabel: 'Embestida + Doble Corte y Fuego',
      ult: 'Rugido de Dragones Gemelos',
      ultLabel: 'Quemadura Espiral + Explosión Final',
    },
    water: {
      style: 'Agua',
      weapon: 'Naginata Helada',
      skill: 'Prisión de Vórtice Azul',
      skillLabel: 'Atracción + Inmovilización Helada',
      ult: 'Tsunami Glacial',
      ultLabel: 'Olas de Empuje + Velocidad Propia',
    },
    earth: {
      style: 'Tierra',
      weapon: 'Martillo de Roca',
      skill: 'Escudo de Impacto',
      skillLabel: 'Guardia y Absorción + Empuje',
      ult: 'Puño del Titán',
      ultLabel: 'Lanzamiento Alto + Onda 360°',
    },
    air: {
      style: 'Aire',
      weapon: 'Bastón Ciclón',
      skill: 'Abanicos de Vendaval',
      skillLabel: 'Búmeran + Impulso de Salto',
      ult: 'Tornado Tempestuoso',
      ultLabel: 'Atracción Continua + Levitación',
    },
    lightning: {
      style: 'Rayo',
      weapon: 'Alabarda Violeta',
      skill: 'Triángulo Eléctrico',
      skillLabel: 'Rayo en Cadena + Aturdimiento',
      ult: 'Lanza del Emperador Trueno',
      ultLabel: 'Rayo Perforante de Largo Alcance',
    },
    magma: {
      style: 'Magma',
      weapon: 'Gran Hacha de Magma',
      skill: 'Fisura Volcánica',
      skillLabel: 'Erupción en 4 Fases + Fuego',
      ult: 'Anillo Volcánico',
      ultLabel: 'Zona de Erupción + Explosión Final',
    },
    metal: {
      style: 'Metal',
      weapon: 'Hoces Gemelas de Acero',
      skill: 'Atadura de Acero',
      skillLabel: 'Gancho de Atracción',
      ult: 'Aplastamiento de Muros',
      ultLabel: 'Prensa Doble + Armadura Férrea',
    },
    blood: {
      style: 'Sangre',
      weapon: 'Cimitarra Carmesí',
      skill: 'Espinas Carmesí',
      skillLabel: 'Drenaje + Sangrado',
      ult: 'Atadura de Luna Roja',
      ultLabel: 'Elevación + Gran Drenaje de Vida',
    },
    sand: {
      style: 'Arena',
      weapon: 'Chakram de Arena',
      skill: 'Anillo de Arena Dorada',
      skillLabel: 'Salto Atrás + Humo Cegador',
      ult: 'Ciclón de Arena',
      ultLabel: 'Tormenta Orbital + Ceguera',
    },
    plant: {
      style: 'Planta',
      weapon: 'Lanza de Enredadera',
      skill: 'Dobles Zarzas',
      skillLabel: 'Enraizado + Regeneración Propia',
      ult: 'Jaula del Bosque',
      ultLabel: 'Prisión + Santuario Curativo',
    },
    mist: {
      style: 'Niebla',
      weapon: 'Abanico de Niebla',
      skill: 'Parpadeo Espectral',
      skillLabel: 'Retrocede HP, Pos y Vista (3s)',
      ult: 'Niebla Confusa',
      ultLabel: 'Sigilo + Zona de Niebla',
    },
    mirror: {
      style: 'Espejo',
      weapon: 'Aro Espejo',
      skill: 'Desvío de Viento',
      skillLabel: 'Parry 2.2x + Curación',
      ult: 'Inversión del Trueno',
      ultLabel: 'Transferir Efectos + Haz de Inversión',
    },
    sonic: {
      style: 'Sónico',
      weapon: 'Alabarda Eco',
      skill: 'Quiebre Resonante',
      skillLabel: 'Alarga CD + Interrumpe Conjuración',
      ult: 'Rugido del Bisonte',
      ultLabel: 'Borra Flechas + Combo de 3 Ondas',
    },
    comet: {
      style: 'Cometa',
      weapon: 'Bastón Cometa',
      skill: 'Intercambio Meteoro',
      skillLabel: 'Intercambio de Posición',
      ult: 'Estasis de Eclipse',
      ultLabel: 'Pausa Temporal + Colapso',
    },
    smoke: {
      style: 'Sol',
      weapon: 'Aros Solares',
      skill: 'Minas de Brasa',
      skillLabel: 'Anillo de Aviso + 3 Minas',
      ult: 'Danza de Dragones',
      ultLabel: 'Levitación + Picado Explosivo',
    },
    combustion: {
      style: 'Explosión',
      weapon: 'Guantelete Explosivo',
      skill: 'Pulso Abrasador',
      skillLabel: 'Orbe Explosivo (13.5m)',
      ult: 'Rayo del Tercer Ojo',
      ultLabel: 'Explosión Larga Distancia (24m)',
    },
    avatar: {
      style: 'Avatar',
      weapon: 'Bastón Cuatro Elementos',
      skill: 'Descarga Elemental',
      skillLabel: '3 Disparos Elementales (16m)',
      ult: 'Convergencia Avatar',
      ultLabel: 'Levitación + Haz Perforante (28m)',
    },
    spirit: {
      style: 'Espíritu',
      weapon: 'Abanicos Espirituales',
      skill: 'Purificación Espiritual',
      skillLabel: 'Onda Espiritual + Lento y Cura (17m)',
      ult: 'Convergencia Armónica',
      ultLabel: 'Anillos Gemelos + Haz (30m)',
    },
    cosmic: {
      style: 'Cósmico',
      weapon: 'Bastón Anillo Estelar',
      skill: 'Destello de Siete Chakras',
      skillLabel: 'Láser Perforante (20m) + Prisa',
      ult: 'Despertar Cósmico',
      ultLabel: 'Corona Estelar + Pilar Nova (34m)',
    },
    ice: {
      style: 'Hielo',
      weapon: 'Mandoble de Cristal Helado',
      skill: 'Ráfaga de Lanzas Heladas',
      skillLabel: 'Deslizamiento Helado + Lanzas',
      ult: 'Prisión de Cero Absoluto',
      ultLabel: 'Jaula de Hielo + Estallido',
    },
    gravity: {
      style: 'Gravedad',
      weapon: 'Martillo Estelar',
      skill: 'Golpe de Gravedad',
      skillLabel: 'Salto Bajo + Caída Atracción',
      ult: 'Singularidad Negra',
      ultLabel: 'Vórtice + Implosión',
    },
    void: {
      style: 'Vacío',
      weapon: 'Hoja de Grieta del Vacío',
      skill: 'Embestida del Vacío',
      skillLabel: 'Teletransporte (8.5m) + Corte',
      ult: 'Horizonte de Sucesos',
      ultLabel: 'Ruptura Dimensional + Estallido',
    },
    poison: {
      style: 'Veneno',
      weapon: 'Hoz de Serpiente',
      skill: 'Niebla Tóxica',
      skillLabel: 'Salto Atrás + Sigilo y Veneno',
      ult: 'Jardín de Plaga',
      ultLabel: 'Campo Tóxico Expansivo',
    },
    crystal: {
      style: 'Cristal',
      weapon: 'Lanza Prisma Carmesí',
      skill: 'Púas de Cristal',
      skillLabel: 'Doble Impulso + Púas Empuje',
      ult: 'Santuario Prisma',
      ultLabel: 'Anillo Cristal + Cura y Estallido',
    },
  },
};

const EFFECT_LABEL_I18N: Record<SupportedLang, Record<string, string>> = {
  ja: {
    speed: '移動速度上昇',
    slowness: '鈍化',
    resistance: '耐性',
    jump_boost: '跳躍力上昇',
    weakness: '弱体化',
    poison: '毒',
    wither: '衰弱',
    blindness: '盲目',
    nausea: '吐き気',
    regeneration: '再生',
    mining_fatigue: '採掘速度低下',
    levitation: '浮遊',
    absorption: '衝撃吸収',
    fire_resistance: '火炎耐性',
  },
  en: {
    speed: 'Speed',
    slowness: 'Slowness',
    resistance: 'Resistance',
    jump_boost: 'Jump Boost',
    weakness: 'Weakness',
    poison: 'Poison',
    wither: 'Wither',
    blindness: 'Blindness',
    nausea: 'Nausea',
    regeneration: 'Regeneration',
    mining_fatigue: 'Mining Fatigue',
    levitation: 'Levitation',
    absorption: 'Absorption',
    fire_resistance: 'Fire Resistance',
  },
  zh: {
    speed: '速度',
    slowness: '缓慢',
    resistance: '抗性提升',
    jump_boost: '跳跃提升',
    weakness: '虚弱',
    poison: '中毒',
    wither: '凋零',
    blindness: '失明',
    nausea: '反胃',
    regeneration: '生命恢复',
    mining_fatigue: '挖掘疲劳',
    levitation: '飘浮',
    absorption: '伤害吸收',
    fire_resistance: '防火',
  },
  ko: {
    speed: '신속',
    slowness: '구속',
    resistance: '저항',
    jump_boost: '점프 강화',
    weakness: '나약함',
    poison: '독',
    wither: '시듦',
    blindness: '실명',
    nausea: '멀미',
    regeneration: '재생',
    mining_fatigue: '채굴 피로',
    levitation: '공중 부양',
    absorption: '흡수',
    fire_resistance: '화염 저항',
  },
  es: {
    speed: 'Velocidad',
    slowness: 'Lentitud',
    resistance: 'Resistencia',
    jump_boost: 'Impulso de Salto',
    weakness: 'Debilidad',
    poison: 'Veneno',
    wither: 'Wither',
    blindness: 'Ceguera',
    nausea: 'Náuseas',
    regeneration: 'Regeneración',
    mining_fatigue: 'Fatiga',
    levitation: 'Levitación',
    absorption: 'Absorción',
    fire_resistance: 'Resistencia al Fuego',
  },
};

const EXTRA_ITEM_NAMES_I18N: Record<
  SupportedLang,
  {
    header: string;
    weaponTag: string;
    ultTag: string;
    gachaScroll: string;
    trainingDummy: string;
    scarecrow: string;
    rankingText: string;
  }
> = {
  ja: {
    header: '## Elemental Craft PvP - 日本語テキスト',
    weaponTag: '武器',
    ultTag: '奥義',
    gachaScroll: '§6元素ガチャの巻物',
    trainingDummy: '練習用ダミー',
    scarecrow: '祝福のカカシ',
    rankingText: 'キル数ランキング',
  },
  en: {
    header: '## Elemental Craft PvP - English Text',
    weaponTag: 'Weapon',
    ultTag: 'Ult',
    gachaScroll: '§6Elemental Gacha Scroll',
    trainingDummy: 'Training Dummy',
    scarecrow: 'Blessed Scarecrow',
    rankingText: 'Kill Ranking',
  },
  zh: {
    header: '## Elemental Craft PvP - 简体中文',
    weaponTag: '武器',
    ultTag: '奥义',
    gachaScroll: '§6元素扭蛋卷轴',
    trainingDummy: '训练假人',
    scarecrow: '赐福稻草人',
    rankingText: '击杀排行榜',
  },
  ko: {
    header: '## Elemental Craft PvP - 한국어',
    weaponTag: '무기',
    ultTag: '궁극기',
    gachaScroll: '§6원소 가챠 두루마리',
    trainingDummy: '연습용 허수아비',
    scarecrow: '축복의 허수아비',
    rankingText: '킬 랭킹',
  },
  es: {
    header: '## Elemental Craft PvP - Español',
    weaponTag: 'Arma',
    ultTag: 'Ult',
    gachaScroll: '§6Pergamino Elemental',
    trainingDummy: 'Muñeco de Práctica',
    scarecrow: 'Espantapájaros Bendito',
    rankingText: 'Ranking de Bajas',
  },
};

function wrapLoreJa(text: string, maxChars = 22): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const lines: string[] = [];
  let remaining = clean;
  while (remaining.length > maxChars) {
    let cut = maxChars;
    for (let i = maxChars; i >= Math.floor(maxChars * 0.6); i--) {
      const ch = remaining[i];
      if (ch === '、' || ch === '。' || ch === '！' || ch === '・' || ch === ' ') {
        cut = i + 1;
        break;
      }
    }
    lines.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) lines.push(remaining);
  return lines;
}

export function buildLocalizedLangFile(lang: SupportedLang = 'ja'): string {
  const meta = EXTRA_ITEM_NAMES_I18N[lang];
  const lines: string[] = [meta.header, ''];
  for (const ab of ABILITIES) {
    if (lang === 'ja') {
      lines.push(`item.${ab.weapon.itemId}.name=[${ab.styleJa}・${meta.weaponTag}] ${ab.weapon.nameJa}`);
      lines.push(`item.${ab.itemSkillId}.name=[${ab.styleJa}] ${ab.skill.nameJa}`);
      lines.push(`item.${ab.itemUltId}.name=[${ab.styleJa}・${meta.ultTag}] ${ab.ult.nameJa}`);
      lines.push(`entity.${ab.entitySkillId}.name=${ab.skill.nameJa}`);
      lines.push(`entity.${ab.entityUltId}.name=${ab.ult.nameJa}`);
    } else {
      const t = ELEMENT_TEXT_I18N[lang][ab.id];
      lines.push(`item.${ab.weapon.itemId}.name=[${t.style} - ${meta.weaponTag}] ${t.weapon}`);
      lines.push(`item.${ab.itemSkillId}.name=[${t.style}] ${t.skill}`);
      lines.push(`item.${ab.itemUltId}.name=[${t.style} - ${meta.ultTag}] ${t.ult}`);
      lines.push(`entity.${ab.entitySkillId}.name=${t.skill}`);
      lines.push(`entity.${ab.entityUltId}.name=${t.ult}`);
    }
  }
  lines.push(`item.elemental:gacha_scroll.name=${meta.gachaScroll}`);
  lines.push(`entity.elemental:training_dummy.name=${meta.trainingDummy}`);
  lines.push(`entity.elemental:scarecrow.name=${meta.scarecrow}`);
  lines.push(`entity.elemental:ranking_text.name=${meta.rankingText}`);
  return lines.join('\n');
}

function buildLoreForLang(
  paramsMap: AbilityParamsMap,
  lang: SupportedLang
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  const effLabels = EFFECT_LABEL_I18N[lang];
  const labels = {
    ja: {
      wRole: '専用武器',
      lClick: '左クリック',
      lClickDesc: '通常攻撃 ＋ 追加効果',
      rClick: '右クリック',
      rClickDesc: '固有モーションの振り攻撃',
      atk: '攻撃力',
      cd: '間隔',
      eff: '追加効果',
      selfTo: '自分に',
      targetTo: '相手に',
      sec: '秒',
      noDrop: '§8※ドロップ不可（インベントリ固定）',
      sRole: 'スキル',
      uRole: '奥義',
      fx: '効果',
      dmg: '威力',
      ct: 'CT',
      cast: '待機',
      castHint: '§8※右クリックで発動 / ドロップ不可',
      scrollTitle: '§6§l【元素ガチャの巻物】',
      scrollUse: '§f右クリック: §eガチャ＆管理メニューを開く',
      scrollF1: '§a機能: §f1回/10連ガチャ・パッシブ装備/解除',
      scrollF2: '§b機能: §f解放属性・ダミー・キル演出・言語切替',
      scrollPity: '§d天井: §f25回連続でSSR確定！ 被りはLv強化＆還元',
      scrollCmd: '§7※コマンド: /function gacha_menu / dummy_spawn / ranking_spawn',
    },
    en: {
      wRole: 'Weapon',
      lClick: 'Left Click',
      lClickDesc: 'Melee attack + bonus effect',
      rClick: 'Right Click',
      rClickDesc: 'Signature swing attack',
      atk: 'ATK',
      cd: 'CD',
      eff: 'On-Hit',
      selfTo: 'Self: ',
      targetTo: 'Target: ',
      sec: 's',
      noDrop: '§8*Locked in inventory (no drop)',
      sRole: 'Skill',
      uRole: 'Ult',
      fx: 'Effect',
      dmg: 'DMG',
      ct: 'CD',
      cast: 'Cast',
      castHint: '§8*Right click to cast / Locked',
      scrollTitle: '§6§l[Elemental Gacha Scroll]',
      scrollUse: '§fRight Click: §eOpen Gacha & Menu',
      scrollF1: '§aFeatures: §fGacha x1/x10 & Passives',
      scrollF2: '§bFeatures: §fElements, Dummy, FX & Language',
      scrollPity: '§dPity: §fGuaranteed SSR every 25 pulls',
      scrollCmd: '§7*Cmd: /function gacha_menu / dummy_spawn / ranking_spawn',
    },
    zh: {
      wRole: '专属武器',
      lClick: '左键',
      lClickDesc: '普通攻击＋追加效果',
      rClick: '右键',
      rClickDesc: '专属挥击动作',
      atk: '攻击力',
      cd: '间隔',
      eff: '命中效果',
      selfTo: '自身',
      targetTo: '目标',
      sec: '秒',
      noDrop: '§8※不可丢弃（背包锁定）',
      sRole: '技能',
      uRole: '奥义',
      fx: '效果',
      dmg: '威力',
      ct: 'CD',
      cast: '蓄力',
      castHint: '§8※右键释放 / 不可丢弃',
      scrollTitle: '§6§l【元素扭蛋卷轴】',
      scrollUse: '§f右键: §e打开扭蛋与管理菜单',
      scrollF1: '§a功能: §f单抽/十连扭蛋・被动管理',
      scrollF2: '§b功能: §f属性・假人・特效・语言切换',
      scrollPity: '§d保底: §f25抽必出SSR！重复升级与返还',
      scrollCmd: '§7※指令: /function gacha_menu / dummy_spawn / ranking_spawn',
    },
    ko: {
      wRole: '전용 무기',
      lClick: '좌클릭',
      lClickDesc: '일반 공격＋추가 효과',
      rClick: '우클릭',
      rClickDesc: '전용 모션 휘두르기 공격',
      atk: '공격력',
      cd: '간격',
      eff: '추가 효과',
      selfTo: '자신: ',
      targetTo: '상대: ',
      sec: '초',
      noDrop: '§8※버리기 불가 (인벤토리 고정)',
      sRole: '스킬',
      uRole: '궁극기',
      fx: '효과',
      dmg: '위력',
      ct: 'CD',
      cast: '대기',
      castHint: '§8※우클릭 발동 / 버리기 불가',
      scrollTitle: '§6§l【원소 가챠 두루마리】',
      scrollUse: '§f우클릭: §e가챠 및 관리 메뉴 열기',
      scrollF1: '§a기능: §f1회/10연 가챠・패시브 장착/해제',
      scrollF2: '§b기능: §f속성・허수아비・이펙트・언어 설정',
      scrollPity: '§d천장: §f25회 연속 시 SSR 확정!',
      scrollCmd: '§7※명령어: /function gacha_menu / dummy_spawn / ranking_spawn',
    },
    es: {
      wRole: 'Arma',
      lClick: 'Clic Izq',
      lClickDesc: 'Ataque normal + efecto extra',
      rClick: 'Clic Der',
      rClickDesc: 'Ataque con animación especial',
      atk: 'ATQ',
      cd: 'CD',
      eff: 'Efecto',
      selfTo: 'Propio: ',
      targetTo: 'Rival: ',
      sec: 's',
      noDrop: '§8*Bloqueado en inventario',
      sRole: 'Habilidad',
      uRole: 'Definitiva',
      fx: 'Efecto',
      dmg: 'DAÑO',
      ct: 'CD',
      cast: 'Carga',
      castHint: '§8*Clic Der para usar / Bloqueado',
      scrollTitle: '§6§l[Pergamino Elemental]',
      scrollUse: '§fClic Der: §eAbrir Gacha y Menú',
      scrollF1: '§aFunciones: §fGacha x1/x10 y Pasivas',
      scrollF2: '§bFunciones: §fElementos, Muñeco, FX e Idioma',
      scrollPity: '§dAsegurado: §fSSR garantizado cada 25 tiradas',
      scrollCmd: '§7*Cmd: /function gacha_menu / dummy_spawn / ranking_spawn',
    },
  }[lang];

  for (const ab of ABILITIES) {
    const p = paramsMap[ab.id];
    const t = lang === 'ja' ? null : ELEMENT_TEXT_I18N[lang][ab.id];
    const styleName = t ? t.style : ab.styleJa;
    const weaponName = t ? t.weapon : ab.weapon.nameJa;
    const skillName = t ? t.skill : ab.skill.nameJa;
    const skillLabel = t ? t.skillLabel : ab.skill.mechanicLabelJa;
    const ultName = t ? t.ult : ab.ult.nameJa;
    const ultLabel = t ? t.ultLabel : ab.ult.mechanicLabelJa;

    const effectName = ab.weapon.onHitEffectId
      ? effLabels[ab.weapon.onHitEffectId] ?? ab.weapon.onHitEffectId
      : '';
    const isSelf =
      ab.weapon.onHitEffectId === 'speed' ||
      ab.weapon.onHitEffectId === 'resistance' ||
      ab.weapon.onHitEffectId === 'jump_boost' ||
      ab.weapon.onHitEffectId === 'regeneration' ||
      ab.weapon.onHitEffectId === 'absorption';
    const effectLine =
      effectName && (ab.weapon.onHitDurationSec ?? 0) > 0
        ? `§e${labels.eff}: §f${isSelf ? labels.selfTo : labels.targetTo}${effectName} (${ab.weapon.onHitDurationSec}${labels.sec})`
        : '';

    const weaponLines = [
      `§6[${styleName} / ${labels.wRole}] §f${weaponName}`,
      `§f${labels.lClick}: §7${labels.lClickDesc}`,
      `§f${labels.rClick}: §7${labels.rClickDesc}`,
      `§c${labels.atk}: §f${p.weaponDamage}  §7|  §a${labels.cd}: §f${p.weaponSwingCooldownSec}${labels.sec}`,
      ...(effectLine ? [effectLine] : []),
      ...(lang === 'ja' ? wrapLoreJa(ab.weapon.summaryJa).map((l) => `§7${l}`) : []),
      labels.noDrop,
    ];
    map[ab.weapon.itemId] = weaponLines.slice(0, 18);

    const skillLines = [
      `§b[${styleName} / ${labels.sRole}] §f${skillName}`,
      `§e${labels.fx}: §f${skillLabel}`,
      `§c${labels.dmg}: §f${p.skill.damage}  §7|  §a${labels.ct}: §f${p.skill.cooldownSec}${labels.sec}`,
      ...(lang === 'ja' ? wrapLoreJa(ab.skill.mechanicDetailJa).map((l) => `§7${l}`) : []),
      labels.castHint,
    ];
    map[ab.itemSkillId] = skillLines.slice(0, 18);

    const effectiveUltCastSec = (
      Math.max(12, Math.min(Math.round(p.ult.castTimeSec * 20 * 0.72), 26)) / 20
    )
      .toFixed(1)
      .replace(/\.0$/, '');
    const ultLines = [
      `§d[${styleName} / ${labels.uRole}] §f${ultName}`,
      `§e${labels.fx}: §f${ultLabel}`,
      `§c${labels.dmg}: §f${p.ult.damage}  §7|  §a${labels.ct}: §f${p.ult.cooldownSec}${labels.sec}  §7|  §6${labels.cast}: §f${effectiveUltCastSec}${labels.sec}`,
      ...(lang === 'ja' ? wrapLoreJa(ab.ult.mechanicDetailJa).map((l) => `§7${l}`) : []),
      labels.castHint,
    ];
    map[ab.itemUltId] = ultLines.slice(0, 18);
  }

  map['elemental:gacha_scroll'] = [
    labels.scrollTitle,
    labels.scrollUse,
    labels.scrollF1,
    labels.scrollF2,
    labels.scrollPity,
    labels.scrollCmd,
  ];
  return map;
}

export function buildItemLoreMapByLang(
  paramsMap: AbilityParamsMap
): Record<SupportedLang, Record<string, string[]>> {
  return {
    ja: buildLoreForLang(paramsMap, 'ja'),
    en: buildLoreForLang(paramsMap, 'en'),
    zh: buildLoreForLang(paramsMap, 'zh'),
    ko: buildLoreForLang(paramsMap, 'ko'),
    es: buildLoreForLang(paramsMap, 'es'),
  };
}
