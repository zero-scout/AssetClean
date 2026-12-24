#pragma once

#include "CoreMinimal.h"
#include "Commandlets/Commandlet.h"
#include "AssetCleanE2ECommandlet.generated.h"

/**
 * Headless E2E commandlet invoked by `npm run e2e:unreal`:
 *   UnrealEditor-Cmd.exe <uproject> -run=AssetCleanE2E -config=<e2e-config.json> -unattended -nop4 -nosplash -NullRHI
 */
UCLASS()
class ASSETCLEANUIEDITOR_API UAssetCleanE2ECommandlet : public UCommandlet
{
	GENERATED_BODY()

public:
	UAssetCleanE2ECommandlet();
	virtual int32 Main(const FString& Params) override;
};
