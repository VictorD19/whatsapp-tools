import { Module } from '@nestjs/common'
import { CampaignsPilotController } from './campaigns-pilot.controller'

@Module({ controllers: [CampaignsPilotController] })
export class CampaignsPilotModule {}
