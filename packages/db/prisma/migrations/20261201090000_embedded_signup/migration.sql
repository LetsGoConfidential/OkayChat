ALTER TABLE "Channel" ADD COLUMN "onboardingMethod" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "Channel" ADD COLUMN "verifiedName" TEXT;
ALTER TABLE "Channel" ADD COLUMN "encryptedRegistrationPin" TEXT;
