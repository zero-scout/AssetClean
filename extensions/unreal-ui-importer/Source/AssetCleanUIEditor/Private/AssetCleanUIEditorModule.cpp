#include "AssetCleanUIEditorModule.h"
#include "AssetCleanMcpServer.h"
#include "SAssetCleanPanel.h"

#include "Framework/Docking/TabManager.h"
#include "LevelEditor.h"
#include "Modules/ModuleManager.h"
#include "ToolMenus.h"
#include "Widgets/Docking/SDockTab.h"
#include "WorkspaceMenuStructure.h"
#include "WorkspaceMenuStructureModule.h"

#define LOCTEXT_NAMESPACE "FAssetCleanUIEditorModule"

const FName FAssetCleanUIEditorModule::TabName(TEXT("AssetCleanUIStudioTab"));

void FAssetCleanUIEditorModule::StartupModule()
{
	if (!IsRunningCommandlet())
	{
		FGlobalTabmanager::Get()->RegisterNomadTabSpawner(
			TabName,
			FOnSpawnTab::CreateRaw(this, &FAssetCleanUIEditorModule::SpawnPanelTab))
			.SetDisplayName(LOCTEXT("TabTitle", "AssetClean UI Studio"))
			.SetTooltipText(LOCTEXT("TabTooltip", "Import PSD/UIIR packages into UMG, reskin widgets, and manage the local MCP server."))
			.SetGroup(WorkspaceMenu::GetMenuStructure().GetToolsCategory());

		UToolMenus::RegisterStartupCallback(
			FSimpleMulticastDelegate::FDelegate::CreateRaw(this, &FAssetCleanUIEditorModule::RegisterMenus));

		if (FAssetCleanMcpServer::Get().LoadEnabledSetting())
		{
			FString StartError;
			if (!FAssetCleanMcpServer::Get().Start(false, 0, &StartError))
			{
				UE_LOG(LogTemp, Warning, TEXT("[AssetClean MCP] Auto-start failed: %s"), *StartError);
			}
		}
	}
}

void FAssetCleanUIEditorModule::ShutdownModule()
{
	FAssetCleanMcpServer::Get().StopServer(false);

	if (!IsRunningCommandlet())
	{
		UToolMenus::UnRegisterStartupCallback(this);
		UToolMenus::UnregisterOwner(this);
		FGlobalTabmanager::Get()->UnregisterNomadTabSpawner(TabName);
	}
}

void FAssetCleanUIEditorModule::OpenPanel()
{
	FGlobalTabmanager::Get()->TryInvokeTab(TabName);
}

void FAssetCleanUIEditorModule::RegisterMenus()
{
	FToolMenuOwnerScoped OwnerScoped(this);
	UToolMenu* ToolsMenu = UToolMenus::Get()->ExtendMenu(TEXT("LevelEditor.MainMenu.Tools"));
	if (!ToolsMenu)
	{
		return;
	}
	FToolMenuSection& Section = ToolsMenu->FindOrAddSection(TEXT("AssetCleanUI"));
	Section.AddMenuEntry(
		TEXT("OpenAssetCleanUIStudio"),
		LOCTEXT("MenuLabel", "AssetClean UI Studio"),
		LOCTEXT("MenuTooltip", "Open the AssetClean UI Studio panel (UMG Import / Reskin / MCP)."),
		FSlateIcon(),
		FUIAction(FExecuteAction::CreateStatic(&FAssetCleanUIEditorModule::OpenPanel)));
}

TSharedRef<SDockTab> FAssetCleanUIEditorModule::SpawnPanelTab(const FSpawnTabArgs& SpawnTabArgs)
{
	return SNew(SDockTab)
		.TabRole(ETabRole::NomadTab)
		[
			SNew(SAssetCleanPanel)
		];
}

#undef LOCTEXT_NAMESPACE

IMPLEMENT_MODULE(FAssetCleanUIEditorModule, AssetCleanUIEditor)
