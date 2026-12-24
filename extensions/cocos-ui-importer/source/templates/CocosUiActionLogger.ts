import { _decorator, Component, Event } from 'cc';

const { ccclass } = _decorator;

/** 一期固定按钮回调，仅用于验证 Cocos Button 事件链路。 */
@ccclass('CocosUiActionLogger')
export class CocosUiActionLogger extends Component {
  onButtonClick(event: Event, customEventData: string): void {
    const sourceNode = event.target;
    // 不承担业务逻辑，输出稳定日志供端到端验收。
    console.log(`[CocosUiStudio] button clicked: ${customEventData}; node=${sourceNode?.name || 'unknown'}`);
  }
}
