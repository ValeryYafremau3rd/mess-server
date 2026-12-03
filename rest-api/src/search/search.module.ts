import { Global, Module } from '@nestjs/common';
import { ElasticsearchModule } from '@nestjs/elasticsearch';
import { SearchService } from './search.service';
import { ConfigService } from '@nestjs/config';

@Global()
@Module({
  imports: [
    ElasticsearchModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        node: configService.get<string>('ELASTICSEARCH_NODE'),
        auth: {
          username: configService.get<string>(
            'ELASTICSEARCH_USERNAME',
            'elastic',
          ),
          password: configService.get<string>('ELASTICSEARCH_PASSWORD', ''),
        },
        tls: {
          rejectUnauthorized: !(
            configService.get('NODE_ENV') === 'development' &&
            configService.get('ELASTICSEARCH_TLS_REJECT_UNAUTHORIZED') ===
              'false'
          ),
        },
      }),
    }),
  ],
  providers: [SearchService],
  exports: [ElasticsearchModule, SearchService],
})
export class SearchModule {}
