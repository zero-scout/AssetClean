import { Icon } from "../ui/Icon";

/* 套餐卡片上的能力清单。专业版、团队版现在可以用兑换码开通，但开通后真正生效的只有四项额度（云端空间、历史版本数、云端项目数、每月 AI 生图点数），
   其余能力还在开发：每条带状态，没做的后面跟一个灰色的“开发中”。官网套餐页和工作台套餐对话框共用。 */

export type PlanFeature = { text: string; /** true = 还在开发，开通后暂时用不到 */ dev?: boolean };

export const DEV_TAG = "开发中";

/** 几项额度上方的一行小字（只给可开通的套餐用）。 */
export function PlanNowCaption() {
  return <span className="plx-cap">现在开通即可使用</span>;
}

/**
 * 能力清单。openable = 这一档现在可以开通：第一条开发中的能力前面插一行“以下能力开发中，上线后自动包含”，
 * 每条开发中的后面带“开发中”标记；免费版没有开发中的条目，按普通清单显示。
 */
export function PlanFeatureList({ features, openable }: { features: PlanFeature[]; openable: boolean }) {
  const firstDev = openable ? features.findIndex((feature) => feature.dev) : -1;
  return (
    <ul>
      {features.map((feature, index) => (
        <FeatureItem key={feature.text} feature={feature} separated={index === firstDev} />
      ))}
    </ul>
  );
}

function FeatureItem({ feature, separated }: { feature: PlanFeature; separated: boolean }) {
  return (
    <>
      {separated && <li className="plx-sep">以下能力开发中，上线后自动包含</li>}
      <li className={feature.dev ? "dev" : undefined}>
        <Icon name="check" size={14} />
        <span>{feature.text}{feature.dev && <span className="soon-tag">{DEV_TAG}</span>}</span>
      </li>
    </>
  );
}
