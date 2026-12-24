#include "SAssetCleanPanel.h"
#include "AssetCleanMcpServer.h"
#include "AssetCleanPsdBridge.h"
#include "AssetCleanUmgImporter.h"
#include "AssetCleanUmgSkin.h"

#include "DesktopPlatformModule.h"
#include "Framework/Application/SlateApplication.h"
#include "HAL/PlatformApplicationMisc.h"
#include "IDesktopPlatform.h"
#include "Styling/AppStyle.h"
#include "Widgets/Input/SButton.h"
#include "Widgets/Input/SEditableTextBox.h"
#include "Widgets/Input/SMultiLineEditableTextBox.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SScrollBox.h"
#include "Widgets/Layout/SSeparator.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/Text/STextBlock.h"

#define LOCTEXT_NAMESPACE "SAssetCleanPanel"

namespace
{
bool PickSingleFile(const FString& Title, const FString& Filter, FString& OutFile)
{
	IDesktopPlatform* Desktop = FDesktopPlatformModule::Get();
	if (!Desktop) return false;
	const void* ParentWindow = FSlateApplication::Get().FindBestParentWindowHandleForDialogs(nullptr);
	TArray<FString> Selected;
	if (Desktop->OpenFileDialog(ParentWindow, Title, FPaths::ProjectDir(), TEXT(""), Filter, EFileDialogFlags::None, Selected) && Selected.Num() > 0)
	{
		OutFile = Selected[0];
		return true;
	}
	return false;
}

bool PickDirectory(const FString& Title, FString& OutDir)
{
	IDesktopPlatform* Desktop = FDesktopPlatformModule::Get();
	if (!Desktop) return false;
	const void* ParentWindow = FSlateApplication::Get().FindBestParentWindowHandleForDialogs(nullptr);
	return Desktop->OpenDirectoryDialog(ParentWindow, Title, FPaths::ProjectDir(), OutDir);
}
} // namespace

void SAssetCleanPanel::Construct(const FArguments& InArgs)
{
	ChildSlot
	[
		SNew(SScrollBox)
		+ SScrollBox::Slot()
		.Padding(12.f)
		[
			SNew(SVerticalBox)

			// Section 1: Import & Reverse Export
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 0.f, 0.f, 6.f)
			[
				SNew(STextBlock)
				.Text(LOCTEXT("ImportHeader", "1. 导入到 Unreal UMG（支持同名增量重导，保留蓝图事件与手动控件）"))
				.Font(FAppStyle::GetFontStyle(TEXT("BoldFont")))
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 2.f, 0.f, 10.f)
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(LOCTEXT("ImportPkgBtn", "导入项目包（.zip）"))
					.OnClicked(this, &SAssetCleanPanel::OnImportPackageClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(LOCTEXT("ImportPsdBtn", "直接导入 PSD"))
					.OnClicked(this, &SAssetCleanPanel::OnImportPsdClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				[
					SNew(SButton)
					.Text(LOCTEXT("ExportStudioBtn", "导出 WBP 回 Studio"))
					.OnClicked(this, &SAssetCleanPanel::OnExportToStudioClicked)
				]
			]

			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 4.f)
			[
				SNew(SSeparator)
			]

			// Section 2: Reskin
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 6.f, 0.f, 4.f)
			[
				SNew(STextBlock)
				.Text(LOCTEXT("SkinHeader", "2. 已有 WidgetBlueprint 无损换皮"))
				.Font(FAppStyle::GetFontStyle(TEXT("BoldFont")))
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 2.f, 0.f, 6.f)
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.VAlign(VAlign_Center)
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(STextBlock)
					.Text(LOCTEXT("WbpPathLabel", "WBP 路径："))
				]
				+ SHorizontalBox::Slot()
				.FillWidth(1.f)
				[
					SAssignNew(WidgetPathBox, SEditableTextBox)
					.HintText(LOCTEXT("WbpPathHint", "/Game/AssetCleanUI/MyUI/WBP_MyUI"))
				]
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 2.f, 0.f, 10.f)
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(LOCTEXT("ExportSkinBtn", "① 导出换皮模板 / PSD"))
					.OnClicked(this, &SAssetCleanPanel::OnExportSkinClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(LOCTEXT("CheckSkinBtn", "② 写回前检查"))
					.OnClicked(this, &SAssetCleanPanel::OnCheckSkinClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				[
					SNew(SButton)
					.Text(LOCTEXT("ApplySkinBtn", "③ 备份并应用换皮"))
					.OnClicked(this, &SAssetCleanPanel::OnApplySkinClicked)
				]
			]

			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 4.f)
			[
				SNew(SSeparator)
			]

			// Section 3: Local MCP Server
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 6.f, 0.f, 4.f)
			[
				SNew(STextBlock)
				.Text(LOCTEXT("McpHeader", "3. AI 助手（本机 8 工具 MCP · 127.0.0.1）"))
				.Font(FAppStyle::GetFontStyle(TEXT("BoldFont")))
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 2.f)
			[
				SNew(STextBlock)
				.Text(this, &SAssetCleanPanel::GetMcpStatusText)
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 2.f, 0.f, 6.f)
			[
				SNew(STextBlock)
				.Text(this, &SAssetCleanPanel::GetMcpUrlText)
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 2.f, 0.f, 10.f)
			[
				SNew(SHorizontalBox)
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(this, &SAssetCleanPanel::GetMcpButtonText)
					.OnClicked(this, &SAssetCleanPanel::OnToggleMcpClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(LOCTEXT("CopyUrlBtn", "复制地址"))
					.OnClicked(this, &SAssetCleanPanel::OnCopyMcpUrlClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				.Padding(0.f, 0.f, 8.f, 0.f)
				[
					SNew(SButton)
					.Text(LOCTEXT("WriteClaudeBtn", "写入 .mcp.json"))
					.OnClicked(this, &SAssetCleanPanel::OnWriteClaudeConfigClicked)
				]
				+ SHorizontalBox::Slot()
				.AutoWidth()
				[
					SNew(SButton)
					.Text(LOCTEXT("WriteCursorBtn", "写入 Cursor 配置"))
					.OnClicked(this, &SAssetCleanPanel::OnWriteCursorConfigClicked)
				]
			]

			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 4.f)
			[
				SNew(SSeparator)
			]

			// Section 4: Logs
			+ SVerticalBox::Slot()
			.AutoHeight()
			.Padding(0.f, 6.f, 0.f, 4.f)
			[
				SNew(STextBlock)
				.Text(LOCTEXT("LogHeader", "运行日志"))
				.Font(FAppStyle::GetFontStyle(TEXT("BoldFont")))
			]
			+ SVerticalBox::Slot()
			.AutoHeight()
			[
				SNew(SBox)
				.MinDesiredHeight(220.f)
				[
					SAssignNew(LogBox, SMultiLineEditableTextBox)
					.IsReadOnly(true)
					.AutoWrapText(true)
				]
			]
		]
	];
}

void SAssetCleanPanel::AppendLog(const FString& Message)
{
	LogHistory += Message + TEXT("\n");
	if (LogBox.IsValid())
	{
		LogBox->SetText(FText::FromString(LogHistory));
	}
	UE_LOG(LogTemp, Log, TEXT("[AssetClean UI] %s"), *Message);
}

FText SAssetCleanPanel::GetMcpStatusText() const
{
	return FAssetCleanMcpServer::Get().IsRunning()
		? LOCTEXT("McpOn", "状态：运行中（仅本机 127.0.0.1 可访问）")
		: LOCTEXT("McpOff", "状态：已停止");
}

FText SAssetCleanPanel::GetMcpUrlText() const
{
	return FText::FromString(TEXT("MCP 地址：") + FAssetCleanMcpServer::Get().GetUrl());
}

FText SAssetCleanPanel::GetMcpButtonText() const
{
	return FAssetCleanMcpServer::Get().IsRunning()
		? LOCTEXT("StopMcp", "停止 MCP 服务")
		: LOCTEXT("StartMcp", "启动 MCP 服务");
}

FReply SAssetCleanPanel::OnImportPackageClicked()
{
	FString ZipPath;
	if (!PickSingleFile(TEXT("选择 AssetClean 项目包（.zip）"), TEXT("AssetClean Zip (*.zip)|*.zip"), ZipPath))
	{
		return FReply::Handled();
	}
	FString Err;
	TSharedPtr<FJsonObject> Res = FAssetCleanUmgImporter::ImportPackage(ZipPath, Err);
	if (!Res.IsValid())
	{
		AppendLog(TEXT("✗ 导入失败：") + Err);
	}
	else
	{
		AppendLog(TEXT("✓ 导入完成：") + FAssetCleanPsdBridge::SerializeJson(Res.ToSharedRef(), true));
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnImportPsdClicked()
{
	FString PsdPath;
	if (!PickSingleFile(TEXT("选择分层 Photoshop PSD"), TEXT("Photoshop PSD (*.psd)|*.psd"), PsdPath))
	{
		return FReply::Handled();
	}
	FAssetCleanPsdOptions Opts;
	FString Err;
	TSharedPtr<FJsonObject> Res = FAssetCleanUmgImporter::ImportPsd(PsdPath, Opts, Err);
	if (!Res.IsValid())
	{
		AppendLog(TEXT("✗ PSD 导入失败：") + Err);
	}
	else
	{
		AppendLog(TEXT("✓ PSD 导入完成：") + FAssetCleanPsdBridge::SerializeJson(Res.ToSharedRef(), true));
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnExportToStudioClicked()
{
	const FString WbpPath = WidgetPathBox.IsValid() ? WidgetPathBox->GetText().ToString().TrimStartAndEnd() : FString();
	if (WbpPath.IsEmpty())
	{
		AppendLog(TEXT("请先在上方填写要导出的 WBP 路径（如 /Game/AssetCleanUI/MyUI/WBP_MyUI）"));
		return FReply::Handled();
	}
	FString OutDir;
	if (!PickDirectory(TEXT("选择导出目录（输出 umg-spec.json 与 assets/）"), OutDir))
	{
		return FReply::Handled();
	}
	FString Err;
	TSharedPtr<FJsonObject> Res = FAssetCleanUmgImporter::ExportWidgetToStudio(WbpPath, OutDir, Err);
	if (!Res.IsValid())
	{
		AppendLog(TEXT("✗ 导出失败：") + Err);
	}
	else
	{
		AppendLog(TEXT("✓ 已导出回 Studio：") + FAssetCleanPsdBridge::SerializeJson(Res.ToSharedRef(), true));
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnExportSkinClicked()
{
	const FString WbpPath = WidgetPathBox.IsValid() ? WidgetPathBox->GetText().ToString().TrimStartAndEnd() : FString();
	if (WbpPath.IsEmpty())
	{
		AppendLog(TEXT("请先填写 WBP 路径"));
		return FReply::Handled();
	}
	FString Err;
	TSharedPtr<FJsonObject> Res = FAssetCleanUmgSkin::ExportSkinPsd(WbpPath, TEXT(""), Err);
	if (!Res.IsValid())
	{
		AppendLog(TEXT("✗ 导出换皮模板失败：") + Err);
	}
	else
	{
		AppendLog(TEXT("✓ 换皮模板已导出：") + FAssetCleanPsdBridge::SerializeJson(Res.ToSharedRef(), true));
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnCheckSkinClicked()
{
	FString InputFile;
	if (!PickSingleFile(TEXT("选择修改后的换皮 PSD 或 .zip"), TEXT("Reskin PSD / Zip (*.psd;*.zip)|*.psd;*.zip"), InputFile))
	{
		return FReply::Handled();
	}
	FString Err;
	TSharedPtr<FJsonObject> Res = FAssetCleanUmgSkin::CheckSkinPsd(InputFile, Err);
	if (!Res.IsValid())
	{
		AppendLog(TEXT("✗ 检查失败：") + Err);
	}
	else
	{
		AppendLog(TEXT("✓ 换皮影响范围：") + FAssetCleanPsdBridge::SerializeJson(Res.ToSharedRef(), true));
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnApplySkinClicked()
{
	FString InputFile;
	if (!PickSingleFile(TEXT("选择要写回的换皮 PSD 或 .zip"), TEXT("Reskin PSD / Zip (*.psd;*.zip)|*.psd;*.zip"), InputFile))
	{
		return FReply::Handled();
	}
	FString Err;
	TSharedPtr<FJsonObject> Res = FAssetCleanUmgSkin::ApplySkinPsd(InputFile, Err);
	if (!Res.IsValid())
	{
		AppendLog(TEXT("✗ 应用换皮失败：") + Err);
	}
	else
	{
		AppendLog(TEXT("✓ 换皮已应用：") + FAssetCleanPsdBridge::SerializeJson(Res.ToSharedRef(), true));
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnToggleMcpClicked()
{
	if (FAssetCleanMcpServer::Get().IsRunning())
	{
		FAssetCleanMcpServer::Get().StopServer(true);
		AppendLog(TEXT("已停止本机 MCP 服务"));
	}
	else
	{
		FString Err;
		if (FAssetCleanMcpServer::Get().Start(true, 0, &Err))
		{
			AppendLog(TEXT("✓ MCP 服务已启动：") + FAssetCleanMcpServer::Get().GetUrl());
		}
		else
		{
			AppendLog(TEXT("✗ 启动 MCP 失败：") + Err);
		}
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnCopyMcpUrlClicked()
{
	const FString Url = FAssetCleanMcpServer::Get().GetUrl();
	FPlatformApplicationMisc::ClipboardCopy(*Url);
	AppendLog(TEXT("已复制 MCP 地址到剪贴板：") + Url);
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnWriteClaudeConfigClicked()
{
	FString OutFile, Err;
	if (FAssetCleanMcpServer::Get().WriteClientConfig(TEXT("claude"), OutFile, Err))
	{
		AppendLog(TEXT("✓ 已写入 Claude Code 配置：") + OutFile);
	}
	else
	{
		AppendLog(TEXT("✗ 写入失败：") + Err);
	}
	return FReply::Handled();
}

FReply SAssetCleanPanel::OnWriteCursorConfigClicked()
{
	FString OutFile, Err;
	if (FAssetCleanMcpServer::Get().WriteClientConfig(TEXT("cursor"), OutFile, Err))
	{
		AppendLog(TEXT("✓ 已写入 Cursor 配置：") + OutFile);
	}
	else
	{
		AppendLog(TEXT("✗ 写入失败：") + Err);
	}
	return FReply::Handled();
}

#undef LOCTEXT_NAMESPACE
