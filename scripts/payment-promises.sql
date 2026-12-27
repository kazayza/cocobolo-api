-- وعود الدفع لشاشة المدفوعات — يُنفَّذ مرة واحدة يدويًا قبل تفعيل
-- وعود الدفع. آمن لإعادة التشغيل، ولا يُنشأ الجدول وقت التشغيل.
IF OBJECT_ID(N'dbo.PaymentPromises', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.PaymentPromises (
        PromiseID INT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_PaymentPromises PRIMARY KEY,
        TransactionID INT NOT NULL,
        PromiseDate DATE NOT NULL,
        Amount DECIMAL(18,2) NOT NULL,
        Status NVARCHAR(20) NOT NULL
            CONSTRAINT DF_PaymentPromises_Status DEFAULT N'Pending',
        Notes NVARCHAR(500) NULL,
        CreatedBy NVARCHAR(100) NULL,
        CreatedAt DATETIME NOT NULL
            CONSTRAINT DF_PaymentPromises_CreatedAt DEFAULT GETDATE(),
        UpdatedBy NVARCHAR(100) NULL,
        UpdatedAt DATETIME NULL
    );
    CREATE INDEX IX_PaymentPromises_Transaction
        ON dbo.PaymentPromises (TransactionID);
    CREATE INDEX IX_PaymentPromises_Status_Date
        ON dbo.PaymentPromises (Status, PromiseDate);
END
GO
