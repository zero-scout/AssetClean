#include "AssetCleanE2ECommandlet.h"
#include "AssetCleanMcpServer.h"
#include "AssetCleanPsdBridge.h"
#include "AssetCleanUmgImporter.h"
#include "AssetCleanUmgSkin.h"

#include "Async/TaskGraphInterfaces.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Button.h"
#include "Components/CanvasPanel.h"
#include "Components/Image.h"
#include "Components/TextBlock.h"
#include "Engine/Texture2D.h"
#include "Fonts/FontCache.h"
#include "Interfaces/ISlateNullRendererModule.h"
#include "Rendering/SlateRenderer.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/EngineVersion.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "WidgetBlueprint.h"

UAssetCleanE2ECommandlet::UAssetCleanE2ECommandlet()
{
	IsClient = false;
	IsEditor = true;
	IsServer = false;
	LogToConsole = true;
}

int32 UAssetCleanE2ECommandlet::Main(const FString& Params)
{
	FString ConfigPath;
	if (!FParse::Value(*Params, TEXT("-config="), ConfigPath) || !FPaths::FileExists(ConfigPath))
	{
		UE_LOG(LogTemp, Error, TEXT("[AssetClean E2E] Missing -config=<path>"));
		return 1;
	}

	FString ConfigText;
	FFileHelper::LoadFileToString(ConfigText, *ConfigPath);
	FString ParseErr;
	TSharedPtr<FJsonObject> Cfg = FAssetCleanPsdBridge::ParseJsonObject(ConfigText, ParseErr);
	if (!Cfg.IsValid())
	{
		UE_LOG(LogTemp, Error, TEXT("[AssetClean E2E] Invalid config JSON: %s"), *ParseErr);
		return 1;
	}

	FString PackageDir, BrowserZip, ReskinPng, ReskinZip, SamplePsd, ReportOut, McpCheckScript;
	Cfg->TryGetStringField(TEXT("packageDir"), PackageDir);
	Cfg->TryGetStringField(TEXT("browserZip"), BrowserZip);
	Cfg->TryGetStringField(TEXT("reskinPng"), ReskinPng);
	Cfg->TryGetStringField(TEXT("reskinZip"), ReskinZip);
	Cfg->TryGetStringField(TEXT("samplePsd"), SamplePsd);
	Cfg->TryGetStringField(TEXT("reportOut"), ReportOut);
	Cfg->TryGetStringField(TEXT("mcpCheckScript"), McpCheckScript);

	TSharedRef<FJsonObject> Checks = MakeShared<FJsonObject>();
	bool bAllOk = true;
	auto Record = [&](const FString& Key, bool bPass, const FString& Detail) {
		TSharedRef<FJsonObject> Item = MakeShared<FJsonObject>();
		Item->SetBoolField(TEXT("ok"), bPass);
		Item->SetStringField(TEXT("detail"), Detail);
		Checks->SetObjectField(Key, Item);
		if (!bPass)
		{
			bAllOk = false;
			UE_LOG(LogTemp, Error, TEXT("[AssetClean E2E] FAIL %s: %s"), *Key, *Detail);
		}
		else
		{
			UE_LOG(LogTemp, Log, TEXT("[AssetClean E2E] PASS %s: %s"), *Key, *Detail);
		}
	};

	FString Err;

	// 1. Import standard package & verify UMG widgets + normalized 9-slice
	TSharedPtr<FJsonObject> ImportRes = FAssetCleanUmgImporter::ImportPackage(PackageDir, Err);
	FString WbpPkgPath;
	if (ImportRes.IsValid())
	{
		const TSharedPtr<FJsonObject>* PfPtr = nullptr;
		if (ImportRes->TryGetObjectField(TEXT("prefab"), PfPtr) && PfPtr && PfPtr->IsValid())
		{
			(*PfPtr)->TryGetStringField(TEXT("path"), WbpPkgPath);
		}
	}
	Record(TEXT("import_package"), ImportRes.IsValid() && !WbpPkgPath.IsEmpty(), WbpPkgPath.IsEmpty() ? Err : WbpPkgPath);

	UWidgetBlueprint* Wbp = LoadObject<UWidgetBlueprint>(nullptr, *(WbpPkgPath + TEXT(".") + FPaths::GetBaseFilename(WbpPkgPath)));
	bool bNineSliceOk = false;
	bool bGlyphsOk = false;
	FString GlyphReport = TEXT("Missing UMG title");
	bool bUserAddedInjected = false;
	if (Wbp && Wbp->WidgetTree)
	{
		TArray<UWidget*> Widgets;
		Wbp->WidgetTree->GetAllWidgets(Widgets);
		for (UWidget* W : Widgets)
		{
			if (UTextBlock* Title = Cast<UTextBlock>(W))
			{
				const FString Value = Title->GetText().ToString();
				if (Value == TEXT("Unreal UMG 实机测试"))
				{
					// A commandlet runs without the editor viewport. Use Slate's own headless font cache.
					auto Renderer = FModuleManager::LoadModuleChecked<ISlateNullRendererModule>("SlateNullRenderer").CreateSlateNullRenderer();
					const FSlateFontInfo Font = Title->GetFont();
					auto& Characters = Renderer->GetFontCache()->GetCharacterList(Font, 1.0f);
					int32 Count = 0;
					GlyphReport.Reset();
					for (const TCHAR C : Value)
					{
						if (C == TEXT(' ')) continue;
						const auto& Entry = Characters.GetCharacter(C, EFontFallback::FF_Max);
						if (Entry.Valid && Entry.Character == C && Entry.GlyphIndex && Entry.USize && Entry.VSize) ++Count;
						else GlyphReport += FString::Printf(TEXT(" missing U+%04X"), static_cast<uint32>(C));
					}
					bGlyphsOk = Count == Value.Len() - 2 && Font.Size == 28;
					GlyphReport = FString::Printf(TEXT("%d glyphs, size %.1f"), Count, static_cast<double>(Font.Size)) + GlyphReport;
				}
			}
			if (UImage* Img = Cast<UImage>(W))
			{
				const FSlateBrush& B = Img->GetBrush();
				if (B.DrawAs == ESlateBrushDrawType::Box && B.Margin.Left > 0.f && B.Margin.Top > 0.f)
				{
					bNineSliceOk = true;
				}
			}
		}
		// Inject a user custom widget to test incremental preservation
		if (UCanvasPanel* RootCanvas = Cast<UCanvasPanel>(Wbp->WidgetTree->RootWidget))
		{
			UTextBlock* UserBadge = Wbp->WidgetTree->ConstructWidget<UTextBlock>(UTextBlock::StaticClass(), TEXT("UserExtraBadge"));
#if WITH_EDITORONLY_DATA
			Wbp->OnVariableAdded(UserBadge->GetFName());
#endif
			UserBadge->SetText(FText::FromString(TEXT("USER_CUSTOM")));
			RootCanvas->AddChildToCanvas(UserBadge);
			FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(Wbp);
			FKismetEditorUtilities::CompileBlueprint(Wbp);
			bUserAddedInjected = true;
		}
	}
	Record(TEXT("umg_title_glyphs"), bGlyphsOk, GlyphReport);
	Record(TEXT("umg_nine_slice_normalized"), bNineSliceOk, bNineSliceOk ? TEXT("ESlateBrushDrawType::Box verified") : TEXT("Missing normalized Box brush"));

	// 2. Incremental re-import from browser-exported UE zip preserving UserExtraBadge
	TSharedPtr<FJsonObject> ReimportRes = FAssetCleanUmgImporter::ImportPackage(BrowserZip, Err);
	bool bUserPreserved = false;
	if (ReimportRes.IsValid() && Wbp && Wbp->WidgetTree)
	{
		bUserPreserved = (Wbp->WidgetTree->FindWidget(TEXT("UserExtraBadge")) != nullptr);
	}
	Record(TEXT("incremental_reimport_preserve_user"), ReimportRes.IsValid() && bUserAddedInjected && bUserPreserved, bUserPreserved ? TEXT("UserExtraBadge preserved") : Err);

	// 3. Direct PSD import
	FAssetCleanPsdOptions PsdOpts;
	PsdOpts.ProjectName = TEXT("UnrealPsdE2E");
	TSharedPtr<FJsonObject> PsdRes = FAssetCleanUmgImporter::ImportPsd(SamplePsd, PsdOpts, Err);
	Record(TEXT("import_psd"), PsdRes.IsValid(), PsdRes.IsValid() ? TEXT("PSD imported to WBP") : Err);

	// 4. Reverse export WBP back to Studio format & verify exported assets[] + PNG on disk
	const FString ExportOutDir = FPaths::Combine(FPaths::GetPath(ConfigPath), TEXT("exported-studio"));
	TSharedPtr<FJsonObject> ExportRes = FAssetCleanUmgImporter::ExportWidgetToStudio(WbpPkgPath, ExportOutDir, Err);
	const FString ExportSpecPath = FPaths::Combine(ExportOutDir, TEXT("umg-spec.json"));
	bool bExportValid = false;
	FString ExportDetail = Err;
	if (ExportRes.IsValid() && FPaths::FileExists(ExportSpecPath))
	{
		FString SpecText;
		FFileHelper::LoadFileToString(SpecText, *ExportSpecPath);
		FString SpecErr;
		TSharedPtr<FJsonObject> SpecObj = FAssetCleanPsdBridge::ParseJsonObject(SpecText, SpecErr);
		const TArray<TSharedPtr<FJsonValue>>* SpecAssets = nullptr;
		if (SpecObj.IsValid() && SpecObj->TryGetArrayField(TEXT("assets"), SpecAssets) && SpecAssets && SpecAssets->Num() >= 1)
		{
			FString RelAssetPath;
			if ((*SpecAssets)[0]->AsObject().IsValid() && (*SpecAssets)[0]->AsObject()->TryGetStringField(TEXT("relativePath"), RelAssetPath))
			{
				const FString ExportedPng = FPaths::Combine(ExportOutDir, RelAssetPath);
				bExportValid = FPaths::FileExists(ExportedPng);
				ExportDetail = FString::Printf(TEXT("assets=%d (%s)"), SpecAssets->Num(), *RelAssetPath);
			}
		}
		else
		{
			ExportDetail = TEXT("umg-spec.json missing exported assets[]");
		}
	}
	Record(TEXT("export_widget_to_studio"), bExportValid, ExportDetail);

	// 5. Reskin export -> check (PSD + zip) -> apply (with backup & in-place pixel verification)
	const FString SkinParent = FPaths::Combine(FPaths::GetPath(ConfigPath), TEXT("skin-out"));
	TSharedPtr<FJsonObject> SkinExport = FAssetCleanUmgSkin::ExportSkinPsd(WbpPkgPath, SkinParent, Err);
	FString SkinPsdPath, SkinTemplateDir;
	if (SkinExport.IsValid())
	{
		SkinExport->TryGetStringField(TEXT("psdPath"), SkinPsdPath);
		SkinExport->TryGetStringField(TEXT("templateDir"), SkinTemplateDir);
	}
	const bool bUtf8DirOk = SkinTemplateDir.Contains(TEXT("\u6362\u76AE"));
	Record(
		TEXT("reskin_export"),
		SkinExport.IsValid() && !SkinPsdPath.IsEmpty() && FPaths::FileExists(SkinPsdPath) && bUtf8DirOk,
		SkinPsdPath.IsEmpty() ? Err : SkinPsdPath);

	bool bReskinCheckOk = false;
	FString ReskinCheckDetail;
	if (!SkinPsdPath.IsEmpty() && FPaths::FileExists(SkinPsdPath))
	{
		FString CheckErr;
		TSharedPtr<FJsonObject> CheckPsdRes = FAssetCleanUmgSkin::CheckSkinPsd(SkinPsdPath, CheckErr);
		bool bZipOk = true;
		int32 ZipImgCount = 0;
		if (!ReskinZip.IsEmpty() && FPaths::FileExists(ReskinZip))
		{
			FString ZipCheckErr;
			TSharedPtr<FJsonObject> CheckZipRes = FAssetCleanUmgSkin::CheckSkinPsd(ReskinZip, ZipCheckErr);
			const TArray<TSharedPtr<FJsonValue>>* ZipImgs = nullptr;
			bZipOk = CheckZipRes.IsValid() && CheckZipRes->TryGetArrayField(TEXT("images"), ZipImgs) && ZipImgs && ZipImgs->Num() >= 1;
			ZipImgCount = ZipImgs ? ZipImgs->Num() : 0;
			if (!bZipOk) CheckErr = ZipCheckErr;
		}
		bReskinCheckOk = CheckPsdRes.IsValid() && bZipOk;
		ReskinCheckDetail = bReskinCheckOk
			? FString::Printf(TEXT("PSD + zip check passed (zipImages=%d)"), ZipImgCount)
			: CheckErr;
	}
	else
	{
		ReskinCheckDetail = TEXT("Skipped: no exported PSD");
	}
	Record(TEXT("reskin_check"), bReskinCheckOk, ReskinCheckDetail);

	bool bReskinApplyOk = false;
	FString ReskinApplyDetail;
	if (!ReskinZip.IsEmpty() && FPaths::FileExists(ReskinZip))
	{
		FString ApplyErr;
		TSharedPtr<FJsonObject> ApplyRes = FAssetCleanUmgSkin::ApplySkinPsd(ReskinZip, ApplyErr);
		FString Status, BackupDir;
		if (ApplyRes.IsValid())
		{
			ApplyRes->TryGetStringField(TEXT("status"), Status);
			ApplyRes->TryGetStringField(TEXT("backupDir"), BackupDir);
		}
		const FString ExpectedBackup = FPaths::Combine(BackupDir, TEXT("T_panel.png"));
		bool bBackupExists = !BackupDir.IsEmpty() && FPaths::FileExists(ExpectedBackup);
		bool bPixelUpdated = false;
		if (Wbp && Wbp->WidgetTree)
		{
			if (UImage* PanelImg = Cast<UImage>(Wbp->WidgetTree->FindWidget(TEXT("Img_sp_panel"))))
			{
				if (UTexture2D* RefTex = Cast<UTexture2D>(PanelImg->GetBrush().GetResourceObject()))
				{
					TArray64<uint8> RawPixels;
					if (RefTex->Source.IsValid() && RefTex->Source.GetMipData(RawPixels, 0) && RawPixels.Num() >= 4)
					{
						// TSF_BGRA8: reskin.png is RGB(210, 75, 45) -> BGRA(45, 75, 210, 255)
						const uint8 B = RawPixels[0];
						const uint8 G = RawPixels[1];
						const uint8 R = RawPixels[2];
						bPixelUpdated = (FMath::Abs(static_cast<int32>(R) - 210) <= 2
							&& FMath::Abs(static_cast<int32>(G) - 75) <= 2
							&& FMath::Abs(static_cast<int32>(B) - 45) <= 2);
					}
				}
			}
		}
		bReskinApplyOk = (Status == TEXT("applied")) && bBackupExists && bPixelUpdated;
		ReskinApplyDetail = FString::Printf(
			TEXT("status=%s backup=%d inPlacePixelUpdated=%d %s"),
			*Status,
			bBackupExists ? 1 : 0,
			bPixelUpdated ? 1 : 0,
			*ApplyErr);
	}
	else
	{
		ReskinApplyDetail = TEXT("Missing reskinZip in e2e-config.json");
	}
	Record(TEXT("reskin_apply"), bReskinApplyOk, ReskinApplyDetail);

	// 6. Start live MCP server and verify tools/list (8 tools) + get_studio_info via official @modelcontextprotocol/sdk client
	// Pump the GameThread task graph while Node runs so MCP GameThread dispatches execute without deadlock.
	bool bMcpStarted = FAssetCleanMcpServer::Get().Start(false, 0, &Err);
	Record(TEXT("mcp_start"), bMcpStarted, bMcpStarted ? FAssetCleanMcpServer::Get().GetUrl() : Err);
	if (bMcpStarted && !McpCheckScript.IsEmpty())
	{
		FString NodeErr;
		const FString NodeExe = FAssetCleanPsdBridge::FindNodeExecutable(NodeErr);
		int32 Rc = -1;
		bool bRan = false;
		FString McpStdOut;
		if (!NodeExe.IsEmpty())
		{
			void* ReadPipe = nullptr;
			void* WritePipe = nullptr;
			FPlatformProcess::CreatePipe(ReadPipe, WritePipe);
			const FString Args = FString::Printf(TEXT("\"%s\" \"%s\" --json"), *McpCheckScript, *FAssetCleanMcpServer::Get().GetUrl());
			FProcHandle Proc = FPlatformProcess::CreateProc(*NodeExe, *Args, false, true, true, nullptr, 0, nullptr, WritePipe, nullptr);
			if (Proc.IsValid())
			{
				bRan = true;
				const double StartTime = FPlatformTime::Seconds();
				while (FPlatformProcess::IsProcRunning(Proc) && (FPlatformTime::Seconds() - StartTime) < 60.0)
				{
					FTaskGraphInterface::Get().ProcessThreadUntilIdle(ENamedThreads::GameThread);
					McpStdOut += FPlatformProcess::ReadPipe(ReadPipe);
					FPlatformProcess::Sleep(0.01f);
				}
				if (FPlatformProcess::IsProcRunning(Proc))
				{
					FPlatformProcess::TerminateProc(Proc, true);
				}
				FPlatformProcess::GetProcReturnCode(Proc, &Rc);
				McpStdOut += FPlatformProcess::ReadPipe(ReadPipe);
				FPlatformProcess::CloseProc(Proc);
			}
			FPlatformProcess::ClosePipe(ReadPipe, WritePipe);
		}
		bool bMcpPayloadOk = false;
		int32 ToolCount = 0;
		FString EngineOut;
		if (bRan && Rc == 0)
		{
			FString JsonErr;
			TSharedPtr<FJsonObject> McpRes = FAssetCleanPsdBridge::ParseJsonObject(McpStdOut.TrimStartAndEnd(), JsonErr);
			if (McpRes.IsValid())
			{
				const TArray<TSharedPtr<FJsonValue>>* ToolsArr = nullptr;
				const TSharedPtr<FJsonObject>* InfoObj = nullptr;
				bool bIsErr = true;
				McpRes->TryGetBoolField(TEXT("isError"), bIsErr);
				if (McpRes->TryGetArrayField(TEXT("tools"), ToolsArr) && ToolsArr)
				{
					ToolCount = ToolsArr->Num();
				}
				if (McpRes->TryGetObjectField(TEXT("info"), InfoObj) && InfoObj && InfoObj->IsValid())
				{
					(*InfoObj)->TryGetStringField(TEXT("engine"), EngineOut);
				}
				bMcpPayloadOk = (!bIsErr && ToolCount == 8 && EngineOut == TEXT("unreal-umg"));
			}
		}
		Record(
			TEXT("mcp_client_check"),
			bMcpPayloadOk,
			bMcpPayloadOk
				? FString::Printf(TEXT("mcp-check.mjs passed (%d tools, engine=%s)"), ToolCount, *EngineOut)
				: FString::Printf(TEXT("mcp-check exit=%d tools=%d engine=%s %s"), Rc, ToolCount, *EngineOut, *NodeErr));
		FAssetCleanMcpServer::Get().StopServer(false);
	}

	TSharedRef<FJsonObject> FinalReport = MakeShared<FJsonObject>();
	FinalReport->SetBoolField(TEXT("ok"), bAllOk);
	FinalReport->SetStringField(TEXT("engine"), TEXT("unreal-umg"));
	FinalReport->SetStringField(TEXT("unrealVersion"), FEngineVersion::Current().ToString());
	FinalReport->SetObjectField(TEXT("checks"), Checks);

	if (!ReportOut.IsEmpty())
	{
		IFileManager::Get().MakeDirectory(*FPaths::GetPath(ReportOut), true);
		FFileHelper::SaveStringToFile(
			FAssetCleanPsdBridge::SerializeJson(FinalReport, true) + TEXT("\n"),
			*ReportOut,
			FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
	}
	return bAllOk ? 0 : 1;
}
