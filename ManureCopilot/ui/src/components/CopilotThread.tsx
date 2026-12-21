import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  type ToolCallMessagePartComponent,
} from '@assistant-ui/react';

const ToolCallView: ToolCallMessagePartComponent = ({ toolName, argsText, result, isError }) => (
  <details className="tool-call">
    <summary>
      工具：{toolName}
      {isError ? ' · 失败' : result !== undefined ? ' · 完成' : ' · 执行中'}
    </summary>
    <pre>{argsText}</pre>
    {result !== undefined && <pre className="tool-result">{result}</pre>}
  </details>
);

function MessageView() {
  return (
    <MessagePrimitive.Root className="message">
      <MessagePrimitive.If user={true}><div className="message-role">你</div></MessagePrimitive.If>
      <MessagePrimitive.If assistant={true}><div className="message-role">Copilot</div></MessagePrimitive.If>
      <MessagePrimitive.Parts
        components={{
          ToolCall: ToolCallView,
          Text: ({ text }) => <div className="message-text">{text}</div>,
        }}
      />
      <MessagePrimitive.Attachments>
        {({ attachment }) => {
          const image = attachment.content?.find((part) => part.type === 'image');
          return image && image.type === 'image'
            ? <img className="message-attachment" src={image.image} alt={attachment.name} />
            : null;
        }}
      </MessagePrimitive.Attachments>
      <MessagePrimitive.Error>
        <div className="message-error">生成失败</div>
      </MessagePrimitive.Error>
    </MessagePrimitive.Root>
  );
}

export function CopilotThread() {
  return (
    <ThreadPrimitive.Root className="thread">
      <ThreadPrimitive.Viewport className="thread-viewport">
        <ThreadPrimitive.Empty className="thread-empty">
          <p>和 ManureCopilot 聊聊，让它查询或改变模拟世界。</p>
          <p>试试：「查看当前角色状态」或「吃一份白米饭」。</p>
        </ThreadPrimitive.Empty>
        <ThreadPrimitive.Messages components={{ Message: MessageView }} />
      </ThreadPrimitive.Viewport>
      <ComposerPrimitive.Root className="composer">
        <ComposerPrimitive.Attachments>
          {({ attachment }) => {
            const image = attachment.content?.find((part) => part.type === 'image');
            return (
              <span className="attachment">
                {image && image.type === 'image'
                  ? <img src={image.image} alt={attachment.name} />
                  : attachment.name}
              </span>
            );
          }}
        </ComposerPrimitive.Attachments>
        <div className="composer-row">
          <ComposerPrimitive.AddAttachment className="composer-button composer-attach" title="添加图片">
            图片
          </ComposerPrimitive.AddAttachment>
          <ComposerPrimitive.Input
            className="composer-input"
            placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
            autoFocus
          />
          <ThreadPrimitive.If running={false}>
            <ComposerPrimitive.Send className="composer-button">发送</ComposerPrimitive.Send>
          </ThreadPrimitive.If>
          <ThreadPrimitive.If running={true}>
            <ComposerPrimitive.Cancel className="composer-button">停止</ComposerPrimitive.Cancel>
          </ThreadPrimitive.If>
        </div>
      </ComposerPrimitive.Root>
    </ThreadPrimitive.Root>
  );
}
