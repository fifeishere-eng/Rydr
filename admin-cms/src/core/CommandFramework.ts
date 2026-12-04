export enum OperationStatus {
  PENDING = 'PENDING',
  VALIDATING = 'VALIDATING',
  CONFIRMING = 'CONFIRMING',
  EXECUTING = 'EXECUTING',
  AUDITING = 'AUDITING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

export interface OperationContext {
  userId: string;
  timestamp: string;
}

export abstract class CommandOperation<TInput, TResult> {
  public status: OperationStatus = OperationStatus.PENDING;
  
  async executePipeline(input: TInput, context: OperationContext): Promise<TResult> {
    try {
      this.status = OperationStatus.VALIDATING;
      await this.validate(input);

      this.status = OperationStatus.EXECUTING;
      const result = await this.execute(input, context);

      this.status = OperationStatus.AUDITING;
      await this.audit(input, result, context);

      this.status = OperationStatus.SUCCESS;
      return result;
    } catch (error) {
      this.status = OperationStatus.FAILED;
      throw error;
    }
  }

  protected abstract validate(input: TInput): Promise<void>;
  protected abstract execute(input: TInput, context: OperationContext): Promise<TResult>;
  protected abstract audit(input: TInput, result: TResult, context: OperationContext): Promise<void>;
}
